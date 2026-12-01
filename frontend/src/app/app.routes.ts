import { Routes } from '@angular/router';
import { AuthPage } from './pages/auth/auth.page';
import { InvestigationPage } from './pages/investigation/investigation.page';
import { GraphPage } from './pages/graph/graph.page';
import { TimelinePage } from './pages/timeline/timeline.page';
import { ReportPage } from './pages/report/report.page';
import { AdminPage } from './pages/admin/admin.page';

export const routes: Routes = [
  { path: 'auth', component: AuthPage },
  { path: 'investigation', component: InvestigationPage },
  { path: 'graph', component: GraphPage },
  { path: 'timeline', component: TimelinePage },
  { path: 'report', component: ReportPage },
  { path: 'admin', component: AdminPage },
  { path: '', pathMatch: 'full', redirectTo: 'auth' },
];
