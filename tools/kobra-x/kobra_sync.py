"""
Reis 3D - envio das impressões da Anycubic Kobra X para o Gestor.

O AnycubicSlicerNext grava um arquivo .gcode.3mf a cada envio para a Kobra X
(em %TEMP%\\ACGcode3mf). Este programa lê esses arquivos (gramas de cada cor,
tempo e nome da peça) e manda para o Gestor como "a confirmar". Lá você
confirma se imprimiu, se falhou ou se não chegou a imprimir.

- Só usa a biblioteca padrão do Python.
- Guarda uma cópia do que leu em historico.jsonl (o Windows pode limpar a TEMP).
- Configuração em kobra_config.json (na mesma pasta), com a chave gerada no Gestor.
- Registro de cada execução em kobra_sync.log.
"""
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "kobra_config.json")
HISTORY = os.path.join(HERE, "historico.jsonl")
SENT = os.path.join(HERE, "enviados.json")
LOG = os.path.join(HERE, "kobra_sync.log")

NAME_RE = re.compile(r"^\d{4}-\d{4}-(?P<title>.+?)(?:_(?:PLA|PETG|ABS|ASA|TPU|PA|PC)[^_]*_\d+(?:\.\d+)?_[0-9hms]+)?\.gcode\.3mf$", re.I)


def log(msg):
    line = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    print(line)
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def default_folder():
    return os.path.join(os.environ.get("TEMP") or os.environ.get("TMP") or "", "ACGcode3mf")


def parse_3mf(path):
    """Lê gramas por cor, tempo e impressora de um .gcode.3mf do AnycubicSlicerNext/Orca."""
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        info = next((n for n in names if n.lower().endswith("slice_info.config")), None)
        if not info:
            return None
        root = ET.fromstring(z.read(info))
        profiles = []
        ps = next((n for n in names if n.lower().endswith("project_settings.config")), None)
        if ps:
            try:
                settings = json.loads(z.read(ps).decode("utf-8", "replace"))
                profiles = settings.get("filament_settings_id") or []
                if isinstance(profiles, str):
                    profiles = [profiles]
            except ValueError:
                profiles = []
    meta = {}
    for m in root.iter("metadata"):
        if m.get("key"):
            meta.setdefault(m.get("key"), m.get("value"))
    lines = []
    for fil in root.iter("filament"):
        try:
            grams = float(fil.get("used_g") or 0)
        except ValueError:
            grams = 0
        if grams <= 0:
            continue
        slot = int(fil.get("id") or 0)
        color = (fil.get("color") or "").lstrip("#")[:6].upper()
        profile = profiles[slot - 1] if 0 < slot <= len(profiles) else ""
        lines.append({"slot": slot, "material": (fil.get("type") or "").strip(), "color_hex": color,
                      "grams": round(grams, 2), "profile": profile})
    try:
        weight = float(meta.get("weight") or 0)
    except ValueError:
        weight = 0
    if not weight:
        weight = round(sum(l["grams"] for l in lines), 2)
    try:
        seconds = int(float(meta.get("prediction") or 0))
    except ValueError:
        seconds = 0
    return {"planned_g": round(weight, 2), "cost_seconds": seconds or None, "lines": lines,
            "printer_model": meta.get("printer_model_id") or ""}


def build_job(path, parsed):
    base = os.path.basename(path)
    m = NAME_RE.match(base)
    title = (m.group("title") if m else base.replace(".gcode.3mf", "")).strip()
    started = dt.datetime.fromtimestamp(os.path.getmtime(path), dt.timezone.utc)
    ended = started + dt.timedelta(seconds=parsed["cost_seconds"] or 0)
    return {"file": base, "printer_name": parsed["printer_model"] or "Anycubic Kobra X", "title": title,
            "started_at": started.isoformat(), "ended_at": ended.isoformat(),
            "planned_g": parsed["planned_g"], "cost_seconds": parsed["cost_seconds"], "lines": parsed["lines"]}


def scan(folder, since, known):
    found = []
    if not os.path.isdir(folder):
        log(f"Pasta não encontrada: {folder}")
        return found
    for dirpath, _dirs, files in os.walk(folder):
        for name in files:
            if not name.lower().endswith(".gcode.3mf") or name in known:
                continue
            path = os.path.join(dirpath, name)
            try:
                if since and dt.datetime.fromtimestamp(os.path.getmtime(path)) < since:
                    continue
                parsed = parse_3mf(path)
            except (OSError, zipfile.BadZipFile, ET.ParseError) as e:
                log(f"Não consegui ler {name}: {e}")
                continue
            if not parsed or not parsed["lines"]:
                log(f"Sem dados de filamento em {name}")
                continue
            found.append(build_job(path, parsed))
    return found


def send(cfg, jobs):
    url = cfg["supabase_url"].rstrip("/") + "/rest/v1/rpc/submit_slicer_jobs"
    body = json.dumps({"p_key": cfg["chave"], "p": jobs}).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "apikey": cfg["anon_key"], "Authorization": "Bearer " + cfg["anon_key"], "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8") or "0")


def main():
    cfg = load_json(CONFIG, None)
    if not cfg or not cfg.get("chave"):
        log("Falta a chave em kobra_config.json (gere em Gestor > Impressoras > Programa da Kobra X).")
        return 2
    folder = cfg.get("pasta") or default_folder()
    since = None
    if cfg.get("desde"):
        since = dt.datetime.fromisoformat(cfg["desde"])

    history = []
    if os.path.exists(HISTORY):
        with open(HISTORY, encoding="utf-8") as f:
            for line in f:
                try:
                    history.append(json.loads(line))
                except ValueError:
                    pass
    known = {h["file"] for h in history}
    new = scan(folder, since, known)
    if new:
        with open(HISTORY, "a", encoding="utf-8") as f:
            for job in new:
                f.write(json.dumps(job, ensure_ascii=False) + "\n")
        history.extend(new)
        log(f"{len(new)} envio(s) novo(s) lido(s) de {folder}")

    sent = set(load_json(SENT, []))
    pending = [h for h in history if h["file"] not in sent]
    if not pending:
        log("Nada novo para enviar.")
        return 0
    try:
        for i in range(0, len(pending), 100):
            batch = pending[i:i + 100]
            added = send(cfg, batch)
            sent.update(h["file"] for h in batch)
            with open(SENT, "w", encoding="utf-8") as f:
                json.dump(sorted(sent), f, ensure_ascii=False, indent=0)
            log(f"Enviado ao Gestor: {len(batch)} ({added} novo(s) a confirmar).")
    except urllib.error.HTTPError as e:
        log(f"O Gestor recusou o envio ({e.code}): {e.read().decode('utf-8', 'replace')[:300]}")
        return 1
    except (urllib.error.URLError, OSError) as e:
        log(f"Sem conexão com o Gestor: {e}. Tento de novo na próxima vez.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
