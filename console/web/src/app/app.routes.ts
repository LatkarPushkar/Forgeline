import { Routes } from '@angular/router';
import { Dashboard } from './pages/dashboard';
import { NewRun } from './pages/new-run';
import { Project } from './pages/project';
import { RunView } from './pages/run';
import { Runs } from './pages/runs';

export const routes: Routes = [
  { path: '', component: Dashboard, title: 'Forgeline' },
  { path: 'new', component: NewRun, title: 'Forgeline' },
  { path: 'runs', component: Runs, title: 'Forgeline' },
  { path: 'runs/:id', loadComponent: () => import('./pages/run').then((m) => m.RunView), title: 'Forgeline' },
  { path: 'projects/:name', component: Project, title: 'Forgeline' },
  { path: 'projects/:name/board', loadComponent: () => import('./pages/board').then((m) => m.Board), title: 'Forgeline' },
  { path: 'projects/:name/graph', loadComponent: () => import('./pages/graph').then((m) => m.Graph), title: 'Forgeline' },
  { path: 'tasks/:name', loadComponent: () => import('./pages/taskset').then((m) => m.TaskSet), title: 'Forgeline' },
  { path: 'setup', loadComponent: () => import('./pages/setup').then((m) => m.Setup), title: 'Forgeline' },
  { path: '**', redirectTo: '' },
];
