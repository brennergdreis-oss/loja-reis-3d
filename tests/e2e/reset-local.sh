#!/usr/bin/env bash
cd "$(dirname "$0")/../.."
SUPABASE_TELEMETRY_DISABLED=1 npx supabase db reset 2>&1 | grep -iE "error|Finished" ; 
SR=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU
for u in admin intruso; do curl -s --noproxy '*' -X POST http://127.0.0.1:54321/auth/v1/admin/users -H "apikey: $SR" -H "Authorization: Bearer $SR" -H "Content-Type: application/json" -d "{\"email\":\"$u@teste.local\",\"password\":\"senha-teste-123\",\"email_confirm\":true}" -o /dev/null -w "$u %{http_code}\n"; done
