/** Pedidos feitos neste aparelho (guardados no navegador) para a página "Minhas encomendas". */
export interface MyOrder { token: string; pedido: number; criado: string; total: number }

const KEY = 'reis3d.meus-pedidos'

export function myOrders(): MyOrder[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v.filter(o => o && typeof o.token === 'string') : []
  } catch { return [] }
}

export function rememberOrder(o: MyOrder) {
  try {
    const list = [o, ...myOrders().filter(x => x.token !== o.token)].slice(0, 30)
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch { /* navegador sem armazenamento: só não lembra */ }
}

export function forgetOrder(token: string) {
  try { localStorage.setItem(KEY, JSON.stringify(myOrders().filter(x => x.token !== token))) } catch { /* ignora */ }
}
