import { SHIP_STEP, STATUS } from '../lib/labels'
import type { DeliveryStatus, OrderStatus } from '../lib/types'
export const StatusBadge = ({ status }: { status: OrderStatus }) =>
  <span className={`status ${STATUS[status].cls}`}>{STATUS[status].label}</span>
/** Encaminhado ou Entregue; não mostra nada antes do envio. */
export const ShipBadge = ({ delivery }: { delivery: DeliveryStatus }) => {
  const s = SHIP_STEP[delivery]
  return s ? <span className={`status ${s.cls}`}>{s.label}</span> : null
}
