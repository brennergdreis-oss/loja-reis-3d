import { STATUS } from '../lib/labels'
import type { OrderStatus } from '../lib/types'
export const StatusBadge = ({ status }: { status: OrderStatus }) =>
  <span className={`status ${STATUS[status].cls}`}>{STATUS[status].label}</span>
