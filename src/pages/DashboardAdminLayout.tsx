import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from '../components/crm-dashboard/Sidebar';
import { Topbar } from '../components/crm-dashboard/Topbar';
import { NotificationPanel } from '../components/crm-dashboard/NotificationPanel';
import { ViewId, UserInfo } from '../components/crm-dashboard/types';
import { ADMIN_NAV, LEADER_NAV, MKT_NAV, VIEW_TITLES } from '../components/crm-dashboard/navData';

// Admin Views
import { AdminDashboardView } from './dashboard/admin/AdminDashboardView';
import { BurnDetectionView } from './dashboard/admin/BurnDetectionView';
import { AlertsView } from './dashboard/admin/AlertsView';
import { ProjectsView } from './dashboard/admin/ProjectsView';
import { ProjectQcExcelView } from './dashboard/admin/ProjectQcExcelView';
import { MetaAdsView } from './dashboard/admin/MetaAdsView';
import { MetaAdAccountsView } from './dashboard/admin/MetaAdAccountsView';
import { TeamsView } from './dashboard/admin/TeamsView';
import { StaffView } from './dashboard/admin/StaffView';
import { AdAccountsView } from './dashboard/admin/AdAccountsView';
import { AgenciesView } from './dashboard/admin/AgenciesView';
import { ProductsView } from './dashboard/admin/ProductsView';
import { MarketsView } from './dashboard/admin/MarketsView';
import { BudgetView } from './dashboard/admin/BudgetView';
import { ReconcileView } from './dashboard/admin/ReconcileView';
import { UpcareMktEmployeesView } from './dashboard/admin/UpcareMktEmployeesView';
import { AdminRankingView } from './dashboard/admin/AdminRankingView';
import { AdminKpisView } from './dashboard/admin/AdminKpisView';
import { CompareView } from './dashboard/admin/CompareView';
import { ReportsRawView } from './dashboard/admin/ReportsRawView';

// Leader Views
import { LeaderDashboardView } from './dashboard/leader/LeaderDashboardView';
import { LeaderRankingView } from './dashboard/leader/LeaderRankingView';
import { LeaderMktView } from './dashboard/leader/LeaderMktView';
import { LeaderTkqcView } from './dashboard/leader/LeaderTkqcView';
import { LeaderBudgetView } from './dashboard/leader/LeaderBudgetView';
import { KpiTargetView } from './dashboard/leader/KpiTargetView';
import { HeatmapView } from './dashboard/leader/HeatmapView';

// MKT Views
import { MktDashboardView } from './dashboard/mkt/MktDashboardView';
import { MktReportView } from './dashboard/mkt/MktReportView';
import { MktBillView } from './dashboard/mkt/MktBillView';
import { MktHistoryView } from './dashboard/mkt/MktHistoryView';
import { MktAccountsView } from './dashboard/mkt/MktAccountsView';

import type { Employee, AuthUser as ReportAuthUser } from '../types';
import {
  CRM_ADMIN_BASE,
  crmAdminPathForView,
  parseCrmAdminPath,
} from '../utils/crmAdminRoutes';
import {
  crmNavTierFromUser,
  defaultViewForTier,
  tierAllowsView,
} from '../utils/crmNavAccess';
import { StitchDataView } from '../components/ui/StitchUI';

const STITCH_DATA_VIEWS: ReadonlySet<ViewId> = new Set([
  'burn-detect',
  'alerts',
  'projects',
  'project-qc-excel',
  'meta-ads',
  'meta-accounts',
  'teams',
  'reports-raw',
  'staff',
  'ad-accounts',
  'agencies',
  'products',
  'markets',
  'budget',
  'reconcile',
  'upcare-mkt',
  'admin-ranking',
  'leader-rank',
  'leader-mkt',
  'leader-tkqc',
  'mkt-history',
  'mkt-accounts',
  'leader-dash',
  'heatmap',
  'compare',
  'mkt-dash',
  'mkt-report',
  'leader-budget',
  'kpis',
  'kpi-target',
  'mkt-bill',
]);

export interface DashboardAdminLayoutProps {
  employees?: Employee[];
  onEmployeesRefresh?: () => void | Promise<void>;
  onClose?: () => void;
  onLogout?: () => void;
  userName?: string;
  userSubtitle?: string;
  avatarUrl?: string | null;
  reportUser?: ReportAuthUser | null;
}

export const DashboardAdminLayout: React.FC<DashboardAdminLayoutProps> = ({
  employees = [],
  onEmployeesRefresh = () => { },
  onClose,
  onLogout,
  userName = 'Admin User',
  userSubtitle = 'Hệ thống cấp cao',
  avatarUrl,
  reportUser = null,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const [isNotifOpen, setIsNotifOpen] = useState(false);

  const parsed = parseCrmAdminPath(location.pathname);

  const tier = useMemo(() => crmNavTierFromUser(reportUser ?? null), [reportUser?.role, reportUser?.vi_tri]);
  useEffect(() => {
    const p = parseCrmAdminPath(location.pathname);
    if (p.ok === false) {
      navigate(`${CRM_ADMIN_BASE}/${p.redirect}`, { replace: true });
      return;
    }
    if (p.legacyTwoSegment) {
      navigate(crmAdminPathForView(p.view), { replace: true });
      return;
    }
    if (!tierAllowsView(tier, p.view)) {
      navigate(crmAdminPathForView(defaultViewForTier(tier)), { replace: true });
    }
  }, [location.pathname, navigate, tier]);

  const currentRole = parsed.ok ? parsed.role : 'admin';
  const currentView = parsed.ok ? parsed.view : 'admin-dash';
  const stitchDataView = STITCH_DATA_VIEWS.has(currentView);
  const stitchShell = true;

  const handleViewChange = (view: ViewId) => {
    navigate(crmAdminPathForView(view));
  };

  const availableNav = tier === 'admin'
    ? ADMIN_NAV
    : tier === 'leader'
      ? [...LEADER_NAV, ...MKT_NAV]
      : MKT_NAV;
  const seenNavViews = new Set<string>();
  const navGroups = availableNav.map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (!tierAllowsView(tier, item.id) || seenNavViews.has(item.id)) return false;
          seenNavViews.add(item.id);
          return true;
        }),
      })).filter((group) => group.items.length > 0);

  // Adapt passed props to UserInfo type
  const userInfo: UserInfo = {
    name: userName,
    role: userSubtitle,
    avatar: userName.slice(0, 2).toUpperCase(),
    avatarBg: currentRole === 'admin' ? 'linear-gradient(135deg, #3d8ef0, #7c4dff)' :
      currentRole === 'leader' ? 'linear-gradient(135deg, #10b981, #3d8ef0)' :
        'linear-gradient(135deg, #f59e0b, #ef4444)'
  };

  const renderContent = () => {
    switch (currentView) {
      // Admin Views
      case 'admin-dash': return <AdminDashboardView viewer={reportUser ?? null} />;
      case 'burn-detect': return <BurnDetectionView />;
      case 'alerts': return <AlertsView />;
      case 'projects': return <ProjectsView />;
      case 'project-qc-excel': return <ProjectQcExcelView />;
      case 'meta-ads': return <MetaAdsView />;
      case 'meta-accounts': return <MetaAdAccountsView />;
      case 'reports-raw': return <ReportsRawView />;
      case 'teams': return <TeamsView />;
      case 'staff':
        return <StaffView onEmployeesRefresh={onEmployeesRefresh} />;
      case 'ad-accounts': return <AdAccountsView />;
      case 'kpis': return <AdminKpisView />;
      case 'agencies': return <AgenciesView />;
      case 'products': return <ProductsView />;
      case 'markets': return <MarketsView />;
      case 'budget': return <BudgetView />;
      case 'reconcile': return <ReconcileView />;
      case 'upcare-mkt': return <UpcareMktEmployeesView />;
      case 'admin-ranking': return <AdminRankingView />;
      case 'compare': return <CompareView />;

      // Leader Views
      case 'leader-dash': return <LeaderDashboardView viewer={reportUser ?? null} />;
      case 'leader-rank': return <LeaderRankingView viewer={reportUser ?? null} />;
      case 'leader-mkt': return <LeaderMktView viewer={reportUser ?? null} />;
      case 'leader-tkqc': return <LeaderTkqcView viewer={reportUser ?? null} />;
      case 'leader-budget': return <LeaderBudgetView />;
      case 'kpi-target': return <KpiTargetView viewer={reportUser ?? null} />;
      case 'heatmap': return <HeatmapView />;

      // MKT Views
      case 'mkt-dash': return <MktDashboardView reportUser={reportUser ?? null} />;
      case 'mkt-report': return <MktReportView reportUser={reportUser} />;
      case 'mkt-bill': return <MktBillView />;
      case 'mkt-history': return <MktHistoryView reportUser={reportUser} employees={employees} />;
      case 'mkt-accounts': return <MktAccountsView reportUser={reportUser} />;

      default:
        return (
          <div className="flex flex-col items-center justify-center h-full text-[var(--text3)] opacity-50 space-y-4 py-20">
            <div className="text-[48px]">🚧</div>
            <div className="text-[16px] font-bold">Zzz... {VIEW_TITLES[currentView] || currentView} đang thi công</div>
          </div>
        );
    }
  };

  return (
    <div className={`dash-theme flex h-screen w-full overflow-hidden font-sans antialiased ${stitchShell ? 'stitch-admin-shell stitch-system' : ''}`}>
      <Sidebar
        currentView={currentView}
        onViewChange={handleViewChange}
        user={userInfo}
        navGroups={navGroups}
        onLogout={onLogout}
        stitch={stitchShell}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <Topbar
          title={VIEW_TITLES[currentView] || 'CRM Mini Ads'}
          onToggleNotif={() => setIsNotifOpen(!isNotifOpen)}
          hasNewNotif={false}
          stitch={stitchShell}
          showGlobalFilters={currentView !== 'meta-ads'}
        />

        <main className={`flex-1 overflow-y-auto dash-scrollbar custom-scrollbar ${stitchShell ? 'stitch-admin-main' : 'p-[12px] bg-[var(--bg0)]'}`}>
          <div className="dash-fade-up w-full">
            {stitchDataView ? <StitchDataView>{renderContent()}</StitchDataView> : renderContent()}
          </div>
        </main>
      </div>

      <NotificationPanel
        isOpen={isNotifOpen}
        onClose={() => setIsNotifOpen(false)}
      />
    </div>
  );
};

export default DashboardAdminLayout;
