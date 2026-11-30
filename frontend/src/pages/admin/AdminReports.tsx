import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { BarChart3, TrendingUp, DollarSign, ShoppingCart, Users, Package, Download, RefreshCw, Calendar, AlertTriangle, Bell, Mail } from 'lucide-react';
import { useToast } from '../../components/admin/Toast';

export default function AdminReports() {
  const [stats, setStats] = useState({
    totalRevenue: 0, orderCount: 0, avgTicket: 0,
    productCount: 0, customerCount: 0, paidOrders: 0,
    pendingOrders: 0, cancelledOrders: 0,
    abandonedTotal: 0, abandonedCount: 0
  });
  const [monthlyData, setMonthlyData] = useState<{ month: string; revenue: number; orders: number }[]>([]);
  const [topProducts, setTopProducts] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [abandonedCarts, setAbandonedCarts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const { toast } = useToast();

  useEffect(() => { fetchReports(); }, []);

  async function fetchReports() {
    setLoading(true);
    try {
      // 1. Try server-side aggregation RPC
      const { data: rpcReports, error: rpcErr } = await supabase.rpc('get_admin_reports_metrics');

      const [
        { count: productCount },
        { count: customerCount },
        { data: orderItems },
        { data: alertData },
        { data: cartsData },
      ] = await Promise.all([
        supabase.from('products').select('*', { count: 'exact', head: true }).eq('is_active', true),
        supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('is_admin', false),
        supabase
          .from('order_items')
          .select('quantity, unit_price, products(title), orders!inner(status, payment_status, payment_processed_at)')
          .not('orders.payment_processed_at', 'is', null)
          .in('orders.payment_status', ['approved', 'paid', 'accredited'])
          .not('orders.status', 'in', '("cancelled","cancelada","refunded","expired")')
          .limit(200),
        supabase.from('admin_alerts').select('*').order('created_at', { ascending: false }).limit(5),
        supabase.from('abandoned_checkouts').select('*').order('created_at', { ascending: false }).limit(10),
      ]);

      const allCarts = cartsData || [];
      const abanRev = allCarts.reduce((s, c) => s + (Number(c.total_amount) || 0), 0);

      setAlerts(alertData || []);
      setAbandonedCarts(allCarts);

      // Compute Top Products
      const productSales: Record<string, { title: string; qty: number; revenue: number }> = {};
      (orderItems || []).forEach((item: any) => {
        const title = item.products?.title || 'Desconocido';
        if (!productSales[title]) productSales[title] = { title, qty: 0, revenue: 0 };
        productSales[title].qty += item.quantity || 0;
        productSales[title].revenue += (item.quantity || 0) * (Number(item.unit_price) || 0);
      });
      setTopProducts(Object.values(productSales).sort((a, b) => b.revenue - a.revenue).slice(0, 10));

      if (!rpcErr && rpcReports) {
        setStats({
          totalRevenue: Number(rpcReports.totalRevenue) || 0,
          orderCount: Number(rpcReports.orderCount) || 0,
          avgTicket: Number(rpcReports.avgTicket) || 0,
          productCount: productCount || 0,
          customerCount: customerCount || 0,
          paidOrders: Number(rpcReports.paidOrders) || 0,
          pendingOrders: Number(rpcReports.pendingOrders) || 0,
          cancelledOrders: Number(rpcReports.cancelledOrders) || 0,
          abandonedTotal: abanRev,
          abandonedCount: allCarts.length
        });

        const rpcMonthly = Array.isArray(rpcReports.monthlyData) ? rpcReports.monthlyData : [];
        setMonthlyData(rpcMonthly.map((m: any) => ({
          month: m.month,
          revenue: Number(m.revenue) || 0,
          orders: Number(m.orders) || 0
        })));
      } else {
        // Fallback: Scoped orders query (last 6 months)
        const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
        const { data: orders } = await supabase
          .from('orders')
          .select('id, total_amount, status, payment_status, payment_processed_at, created_at')
          .gte('created_at', sixMonthsAgo)
          .limit(500);

        const allOrders = orders || [];
        const isPaidOrder = (o: any) =>
          Boolean(
            o.payment_processed_at &&
            ['approved', 'paid', 'accredited'].includes(String(o.payment_status || '').toLowerCase()) &&
            !['cancelled', 'cancelada', 'refunded', 'expired'].includes(String(o.status || '').toLowerCase())
          );
        const paid = allOrders.filter(isPaidOrder);
        const revenue = paid.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
        const pending = allOrders.filter(o => ['pending', 'awaiting_payment'].includes(o.status)).length;
        const cancelled = allOrders.filter(o => ['cancelled', 'cancelada', 'expired'].includes(o.status)).length;

        setStats({
          totalRevenue: revenue,
          orderCount: allOrders.length,
          avgTicket: paid.length ? Math.round(revenue / paid.length) : 0,
          productCount: productCount || 0,
          customerCount: customerCount || 0,
          paidOrders: paid.length,
          pendingOrders: pending,
          cancelledOrders: cancelled,
          abandonedTotal: abanRev,
          abandonedCount: allCarts.length
        });

        // Group by month
        const monthMap: Record<string, { revenue: number; orders: number }> = {};
        allOrders.forEach(o => {
          const d = new Date(o.created_at);
          const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          if (!monthMap[key]) monthMap[key] = { revenue: 0, orders: 0 };
          monthMap[key].orders++;
          if (isPaidOrder(o)) monthMap[key].revenue += Number(o.total_amount) || 0;
        });
        const monthly = Object.entries(monthMap)
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(-6)
          .map(([month, data]) => ({ month, ...data }));
        setMonthlyData(monthly);
      }
    } catch (err) {
      console.error('Reports fetch error:', err);
      toast({ title: 'Error cargando reportes', type: 'error' });
    } finally {
      setLoading(false);
    }
  }

  async function exportCSV() {
    const { data } = await supabase.from('orders').select('id, total_amount, status, created_at, customer:profiles(email)');
    if (!data || data.length === 0) return;
    const header = 'ID,Email,Total,Estado,Fecha\n';
    const rows = data.map((o: any) => `${o.id},${o.customer?.email || ''},${o.total_amount},${o.status},${o.created_at}`).join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `reporte_pedidos_${new Date().toISOString().slice(0,10)}.csv`;
    a.click(); URL.revokeObjectURL(url);
  }

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6">{[1,2,3,4].map(i => <div key={i} className="bg-white h-28 rounded-xl border border-gray-200" />)}</div>
        <div className="bg-white h-72 rounded-xl border border-gray-200" />
      </div>
    );
  }

  const maxRev = Math.max(...monthlyData.map(m => m.revenue), 1);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><BarChart3 className="w-6 h-6 text-primary-600" /> Reportes & Analítica</h2>
          <p className="text-sm text-gray-500 mt-1">Datos en tiempo real desde Supabase</p>
        </div>
        <div className="flex gap-2">
          <button onClick={exportCSV} className="btn-secondary text-sm flex items-center gap-2">
            <Download className="w-4 h-4" /> Exportar CSV
          </button>
          <button onClick={fetchReports} className="btn-secondary text-sm flex items-center gap-2">
            <RefreshCw className="w-4 h-4" /> Actualizar
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Ingresos Totales', value: `$${stats.totalRevenue.toLocaleString()}`, icon: DollarSign, color: 'bg-green-50 text-green-600', sub: `${stats.paidOrders} pedidos cobrados` },
          { label: 'Ticket Promedio', value: `$${stats.avgTicket.toLocaleString()}`, icon: TrendingUp, color: 'bg-blue-50 text-blue-600', sub: 'Por pedido pagado' },
          { label: 'Total Pedidos', value: stats.orderCount.toString(), icon: ShoppingCart, color: 'bg-purple-50 text-purple-600', sub: `${stats.pendingOrders} pendientes · ${stats.cancelledOrders} cancelados` },
          { label: 'Clientes', value: stats.customerCount.toString(), icon: Users, color: 'bg-indigo-50 text-indigo-600', sub: `${stats.productCount} productos en catálogo` },
        ].map(kpi => (
          <div key={kpi.label} className="bg-white rounded-xl border border-gray-200 p-5 shadow-sm hover:shadow-md transition-shadow">
            <div className="flex justify-between items-start">
              <span className="text-xs font-bold text-gray-500 uppercase tracking-widest">{kpi.label}</span>
              <div className={`p-2 rounded-lg ${kpi.color}`}><kpi.icon className="w-4 h-4" /></div>
            </div>
            <div className="text-2xl font-black text-gray-900 mt-3">{kpi.value}</div>
            <p className="text-[11px] text-gray-400 mt-1">{kpi.sub}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        {/* Revenue Chart */}
        <div className="xl:col-span-3 bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
          <h3 className="font-bold text-gray-900 mb-6 flex items-center gap-2"><Calendar className="w-4 h-4 text-gray-400" /> Ingresos por Mes</h3>
          {monthlyData.length === 0 ? (
            <div className="h-48 flex items-center justify-center text-gray-400 text-sm">No hay datos suficientes para graficar</div>
          ) : (
            <div className="space-y-3">
              {monthlyData.map(m => (
                <div key={m.month} className="flex items-center gap-4">
                  <span className="text-xs font-bold text-gray-500 w-16 flex-shrink-0">{m.month}</span>
                  <div className="flex-1 bg-gray-100 rounded-full h-8 relative overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-primary-500 to-primary-400 rounded-full transition-all duration-700 flex items-center justify-end pr-3"
                      style={{ width: `${Math.max((m.revenue / maxRev) * 100, 5)}%` }}
                    >
                      <span className="text-[10px] font-black text-white whitespace-nowrap">${m.revenue.toLocaleString()}</span>
                    </div>
                  </div>
                  <span className="text-xs text-gray-400 w-16 text-right flex-shrink-0">{m.orders} ped.</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Top Products */}
        <div className="xl:col-span-2 bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b bg-gray-50/50">
            <h3 className="font-bold text-gray-900 flex items-center gap-2"><Package className="w-4 h-4 text-gray-400" /> Top Productos</h3>
          </div>
          {topProducts.length === 0 ? (
            <div className="p-8 text-center text-gray-400 text-sm">Sin datos de ventas aún</div>
          ) : (
            <div className="divide-y divide-gray-50">
              {topProducts.map((p, i) => (
                <div key={i} className="px-6 py-3 flex items-center justify-between hover:bg-gray-50/50 transition-colors">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs font-black text-gray-300 w-5">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-gray-800 truncate">{p.title}</p>
                      <p className="text-[11px] text-gray-400">{p.qty} unidades vendidas</p>
                    </div>
                  </div>
                  <span className="text-sm font-black text-gray-900 whitespace-nowrap">${p.revenue.toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Abandoned Carts */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b bg-gray-50/50 flex justify-between items-center">
            <h3 className="font-bold text-gray-900 flex items-center gap-2"><ShoppingCart className="w-4 h-4 text-orange-500" /> Carritos Abandonados ({stats.abandonedCount})</h3>
            <span className="text-xs font-black text-orange-600 bg-orange-100 px-2 py-1 rounded">Riesgo: ${stats.abandonedTotal.toLocaleString()}</span>
          </div>
          {abandonedCarts.length === 0 ? (
            <div className="p-8 text-center text-gray-400 text-sm">No hay carritos abandonados recientes</div>
          ) : (
            <div className="divide-y divide-gray-50 max-h-[300px] overflow-y-auto">
              {abandonedCarts.map((c, i) => (
                <div key={i} className="px-6 py-4 flex items-center justify-between hover:bg-gray-50/50 transition-colors">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-gray-800 truncate">{c.email || 'Usuario Anónimo'}</p>
                    <p className="text-[11px] text-gray-400">{new Date(c.created_at).toLocaleString()}</p>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-sm font-black text-gray-900 whitespace-nowrap">${c.total_amount.toLocaleString()}</span>
                    {c.recovery_email_sent ? (
                       <span className="text-[10px] font-black text-green-600 bg-green-50 px-2 py-1 rounded">ENVIADO</span>
                    ) : (
                       <button 
                          onClick={async () => {
                             try {
                               await supabase.functions.invoke('transactional-emails', { body: { type: 'abandoned_cart', cart_id: c.id }});
                               setAbandonedCarts(prev => prev.map(cart => cart.id === c.id ? { ...cart, recovery_email_sent: true } : cart));
                               toast.success("Email de recuperación enviado");
                             } catch (e) {
                               console.error(e);
                               toast.error("Error al enviar email de recuperación");
                             }
                          }}
                          className="text-blue-600 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded text-[10px] font-black tracking-widest uppercase items-center gap-1 flex transition-colors"
                       >
                         <Mail className="w-3 h-3" /> Recuperar
                       </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Alerts & Notifications */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b bg-gray-50/50">
             <h3 className="font-bold text-gray-900 flex items-center gap-2"><Bell className="w-4 h-4 text-gray-400" /> Alertas del Sistema & BI</h3>
          </div>
          {alerts.length === 0 ? (
             <div className="p-8 text-center text-gray-400 text-sm">Todo funciona correctamente. No hay alertas.</div>
          ) : (
             <div className="divide-y divide-gray-50">
               {alerts.map((a, i) => (
                  <div key={i} className="px-6 py-4 flex items-start gap-4 hover:bg-gray-50 transition-colors">
                     <div className={`mt-0.5 p-2 rounded-full flex-shrink-0 ${a.type === 'critical' ? 'bg-red-100 text-red-600' : a.type === 'warning' ? 'bg-yellow-100 text-yellow-600' : a.type === 'success' ? 'bg-green-100 text-green-600' : 'bg-blue-100 text-blue-600'}`}>
                        {a.type === 'critical' || a.type === 'warning' ? <AlertTriangle className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
                     </div>
                     <div>
                        <h4 className="text-sm font-bold text-gray-900">{a.title}</h4>
                        <p className="text-xs text-gray-500 mt-1 leading-relaxed">{a.description}</p>
                        <p className="text-[10px] text-gray-400 mt-2 font-mono">{new Date(a.created_at).toLocaleString()}</p>
                     </div>
                  </div>
               ))}
             </div>
          )}
        </div>
      </div>
    </div>
  );
}
