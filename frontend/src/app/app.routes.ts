import { Routes } from '@angular/router';
import { authGuard, guestGuard } from './core/auth/auth.guard';
import { roleGuard } from './core/auth/role.guard';
import { AuthPage } from './pages/auth/auth.page';
import { InvestigationPage } from './pages/investigation/investigation.page';
import { GraphPage } from './pages/graph/graph.page';
import { TimelinePage } from './pages/timeline/timeline.page';
import { ReportPage } from './pages/report/report.page';
import { AdminPage } from './pages/admin/admin.page';

export const routes: Routes = [
  { path: 'auth', component: AuthPage, canActivate: [guestGuard] },
  {
    path: 'investigation',
    component: InvestigationPage,
    canActivate: [authGuard, roleGuard],
    data: { roles: ['investigator', 'admin'] },
  },
  {
    path: 'graph/:id',
    component: GraphPage,
    canActivate: [authGuard, roleGuard],
    data: { roles: ['investigator', 'admin'] },
  },
  { path: 'graph', pathMatch: 'full', redirectTo: 'investigation' },
  {
    path: 'timeline',
    component: TimelinePage,
    canActivate: [authGuard, roleGuard],
    data: { roles: ['investigator', 'admin'] },
  },
  {
    path: 'report',
    component: ReportPage,
    canActivate: [authGuard, roleGuard],
    data: { roles: ['investigator', 'admin'] },
  },
  {
    path: 'admin',
    component: AdminPage,
    canActivate: [authGuard, roleGuard],
    data: { roles: ['admin'] },
  },
  { path: '', pathMatch: 'full', redirectTo: 'investigation' },
  { path: '**', redirectTo: 'investigation' },
];
