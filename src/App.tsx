import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import StoreLayout from './store/StoreLayout'
import Catalog from './store/Catalog'
import ProductPage from './store/ProductPage'
import Login from './admin/Login'
import AdminLayout from './admin/AdminLayout'
import ProductsAdmin from './admin/ProductsAdmin'
import CategoriesAdmin from './admin/CategoriesAdmin'
import SettingsAdmin from './admin/SettingsAdmin'
import CustomersAdmin from './admin/CustomersAdmin'
import CustomerDetail from './admin/CustomerDetail'
import OrdersAdmin from './admin/OrdersAdmin'
import OrderForm from './admin/OrderForm'
import OrderDetail from './admin/OrderDetail'
import Receivables from './admin/Receivables'
import CashFlow from './admin/CashFlow'
import { AuthProvider } from './lib/auth'
import { ToastProvider } from './components/Toast'
import { supabaseConfigured } from './lib/supabase'

export default function App() {
  if (!supabaseConfigured) {
    return <div className="center-screen"><div className="alert error">
      Configuração ausente: defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY.</div></div>
  }
  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<StoreLayout />}>
              <Route index element={<Catalog />} />
              <Route path="produto/:slug" element={<ProductPage />} />
            </Route>
            <Route path="gestor/login" element={<Login />} />
            <Route path="gestor" element={<AdminLayout />}>
              <Route index element={<Navigate to="pedidos" replace />} />
              <Route path="pedidos" element={<OrdersAdmin />} />
              <Route path="pedidos/novo" element={<OrderForm />} />
              <Route path="pedidos/:id" element={<OrderDetail />} />
              <Route path="pedidos/:id/editar" element={<OrderForm />} />
              <Route path="clientes" element={<CustomersAdmin />} />
              <Route path="clientes/:id" element={<CustomerDetail />} />
              <Route path="recebimentos" element={<Receivables />} />
              <Route path="caixa" element={<CashFlow />} />
              <Route path="produtos" element={<ProductsAdmin />} />
              <Route path="categorias" element={<CategoriesAdmin />} />
              <Route path="configuracoes" element={<SettingsAdmin />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  )
}
