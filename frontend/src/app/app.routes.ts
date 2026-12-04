import { Routes } from '@angular/router';
import { authGuard, guestGuard } from './core/auth/auth.guard';
import { roleGuard } from './core/auth/role.guard';
import { AuthPage } from './pages/auth/auth.page';
import { InvestigationPage } from './pages/investigation/investigation.page';
import { NoAccessPage } from './pages/no-access/no-access.page';

const INVESTIGATOR_ONLY = { roles: ['investigator'] };

export const routes: Routes = [
  { path: 'auth', component: AuthPage, canActivate: [guestGuard] },
  {
    path: 'investigation',
    component: InvestigationPage,
    canActivate: [authGuard, roleGuard],
    data: INVESTIGATOR_ONLY,
  },
  {
    path: 'graph/:id',
    loadComponent: () => import('./pages/graph/graph.page').then((m) => m.GraphPage),
    canActivate: [authGuard, roleGuard],
    data: INVESTIGATOR_ONLY,
  },
  { path: 'graph', pathMatch: 'full', redirectTo: 'investigation' },
  {
    path: 'timeline/:id',
    loadComponent: () => import('./pages/timeline/timeline.page').then((m) => m.TimelinePage),
    canActivate: [authGuard, roleGuard],
    data: INVESTIGATOR_ONLY,
  },
  { path: 'timeline', pathMatch: 'full', redirectTo: 'investigation' },
  {
    path: 'report/:id',
    loadComponent: () => import('./pages/report/report.page').then((m) => m.ReportPage),
    canActivate: [authGuard, roleGuard],
    data: INVESTIGATOR_ONLY,
  },
  { path: 'report', pathMatch: 'full', redirectTo: 'investigation' },
  {
    path: 'admin',
    loadComponent: () => import('./pages/admin/admin.page').then((m) => m.AdminPage),
    canActivate: [authGuard, roleGuard],
    data: { roles: ['admin'] },
  },
  { path: 'no-access', component: NoAccessPage, canActivate: [authGuard] },
  { path: '', pathMatch: 'full', redirectTo: 'investigation' },
  { path: '**', redirectTo: 'investigation' },
];
