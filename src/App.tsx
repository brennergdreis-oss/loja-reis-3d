import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import StoreLayout from './store/StoreLayout'
import Catalog from './store/Catalog'
import ProductPage from './store/ProductPage'
import CartPage from './store/CartPage'
const CheckoutPage = lazy(() => import('./store/CheckoutPage'))
const OrderPage = lazy(() => import('./store/OrderPage'))
const MyOrdersPage = lazy(() => import('./store/MyOrdersPage'))
const ReviewPage = lazy(() => import('./store/ReviewPage'))
const HelpPage = lazy(() => import('./store/HelpPage'))
import { CartProvider } from './lib/cart'
const Login = lazy(() => import('./admin/Login'))
const AdminLayout = lazy(() => import('./admin/AdminLayout'))
const ProductsAdmin = lazy(() => import('./admin/ProductsAdmin'))
const CategoriesAdmin = lazy(() => import('./admin/CategoriesAdmin'))
const SettingsAdmin = lazy(() => import('./admin/SettingsAdmin'))
const CustomersAdmin = lazy(() => import('./admin/CustomersAdmin'))
const CustomerDetail = lazy(() => import('./admin/CustomerDetail'))
const OrdersAdmin = lazy(() => import('./admin/OrdersAdmin'))
const OrderForm = lazy(() => import('./admin/OrderForm'))
const OrderDetail = lazy(() => import('./admin/OrderDetail'))
const Receivables = lazy(() => import('./admin/Receivables'))
const CashFlow = lazy(() => import('./admin/CashFlow'))
const Dashboard = lazy(() => import('./admin/Dashboard'))
const QuotesAdmin = lazy(() => import('./admin/QuotesAdmin'))
const QuoteForm = lazy(() => import('./admin/QuoteForm'))
const QuoteDetail = lazy(() => import('./admin/QuoteDetail'))
const Deliveries = lazy(() => import('./admin/Deliveries'))
const SuppliersAdmin = lazy(() => import('./admin/SuppliersAdmin'))
const Pricing = lazy(() => import('./admin/Pricing'))
const Backup = lazy(() => import('./admin/Backup'))
const Atendimento = lazy(() => import('./admin/Atendimento'))
const Conversa = lazy(() => import('./admin/Conversa'))
const WhatsAppSettings = lazy(() => import('./admin/WhatsAppSettings'))
const Filaments = lazy(() => import('./admin/Filaments'))
const Printers = lazy(() => import('./admin/Printers'))
const Production = lazy(() => import('./admin/Production'))
const Marketplaces = lazy(() => import('./admin/Marketplaces'))
const MarketplaceReturn = lazy(() => import('./admin/MarketplaceReturn'))
const WeeklyReport = lazy(() => import('./admin/WeeklyReport'))
const ReviewsAdmin = lazy(() => import('./admin/ReviewsAdmin'))
const MugRanking = lazy(() => import('./admin/MugRanking'))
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
        <CartProvider>
        <BrowserRouter>
          <Suspense fallback={<div className="center-screen">Carregando...</div>}>
          <Routes>
            <Route element={<StoreLayout />}>
              <Route index element={<Catalog />} />
              <Route path="produto/:slug" element={<ProductPage />} />
              <Route path="carrinho" element={<CartPage />} />
              <Route path="finalizar" element={<CheckoutPage />} />
              <Route path="pedido/:token" element={<OrderPage />} />
              <Route path="depoimento/:token" element={<ReviewPage />} />
              <Route path="minhas-encomendas" element={<MyOrdersPage />} />
              <Route path="acompanhar" element={<MyOrdersPage />} />
              <Route path="ajuda" element={<Navigate to="/ajuda/duvidas" replace />} />
              <Route path="ajuda/:topic" element={<HelpPage />} />
            </Route>
            <Route path="gestor/login" element={<Login />} />
            <Route path="gestor" element={<AdminLayout />}>
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="relatorio" element={<WeeklyReport />} />
              <Route path="ranking-canecas" element={<MugRanking />} />
              <Route path="atendimento" element={<Atendimento />} />
              <Route path="atendimento/configurar" element={<WhatsAppSettings />} />
              <Route path="atendimento/:id" element={<Conversa />} />
              <Route path="orcamentos" element={<QuotesAdmin />} />
              <Route path="orcamentos/novo" element={<QuoteForm />} />
              <Route path="orcamentos/:id" element={<QuoteDetail />} />
              <Route path="orcamentos/:id/editar" element={<QuoteForm />} />
              <Route path="entregas" element={<Deliveries />} />
              <Route path="depoimentos" element={<ReviewsAdmin />} />
              <Route path="fornecedores" element={<SuppliersAdmin />} />
              <Route path="filamentos" element={<Filaments />} />
              <Route path="impressoras" element={<Printers />} />
              <Route path="producao" element={<Production />} />
              <Route path="marketplaces" element={<Marketplaces />} />
              <Route path="marketplaces/retorno" element={<MarketplaceReturn />} />
              <Route path="precificacao" element={<Pricing />} />
              <Route path="backup" element={<Backup />} />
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
          </Suspense>
        </BrowserRouter>
        </CartProvider>
      </AuthProvider>
    </ToastProvider>
  )
}
