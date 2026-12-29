/** Every page, in one place. */
import * as stylex from '@stylexjs/stylex'
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  redirect,
  useMatches,
  type RouterHistory,
} from '@tanstack/react-router'
import type { Api } from './api.ts'
import { Footer } from './components/Footer.tsx'
import { Navbar } from './components/Navbar.tsx'
import { RouteError } from './components/RouteError.tsx'
import { DataStep } from './routes/DataStep.tsx'
import { EvaluateStep } from './routes/EvaluateStep.tsx'
import { GroupsStep } from './routes/GroupsStep.tsx'
import { ModelsStep } from './routes/ModelsStep.tsx'
import { NewProjectPage } from './routes/NewProjectPage.tsx'
import { NotFound } from './routes/NotFound.tsx'
import { ProjectLayout } from './routes/ProjectLayout.tsx'
import { ProjectsPage } from './routes/ProjectsPage.tsx'
import { ResultsStep } from './routes/ResultsStep.tsx'
import { SalesStep } from './routes/SalesStep.tsx'
import { VariablesStep } from './routes/VariablesStep.tsx'
import { isStep } from './steps.ts'
import { spacing } from './theme/tokens.stylex.ts'

const styles = stylex.create({
  // Fills the window whatever the browser's default margin is, without global CSS.
  root: {
    position: 'fixed',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'system-ui, sans-serif',
  },
  page: { flexGrow: 1, minHeight: 0, overflowY: 'auto', padding: spacing.medium },
  // A page that lays out the whole area itself.
  fullBleed: { flexGrow: 1, minHeight: 0, overflow: 'hidden' },
})

const rootRoute = createRootRouteWithContext<Api>()({
  component: function RootLayout() {
    const fullBleed = useMatches({
      select: (matches) => matches.some((match) => match.staticData.fullBleed),
    })
    return (
      <div {...stylex.props(styles.root)}>
        <Navbar />
        <main {...stylex.props(fullBleed ? styles.fullBleed : styles.page)}>
          <Outlet />
        </main>
        <Footer />
      </div>
    )
  },
})

/** Every page but "not found". It loads something first, so nobody sees one signed out. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  loader: ({ context: { queryClient, trpc } }) =>
    queryClient.ensureQueryData(trpc.about.queryOptions()),
})

const projectsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  loader: ({ context: { queryClient, trpc } }) =>
    queryClient.ensureQueryData(trpc.projects.list.queryOptions()),
  component: ProjectsPage,
})

const newProjectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'projects/new',
  component: NewProjectPage,
})

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const projectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'projects/$projectId',
  staticData: { fullBleed: true },
  params: {
    parse: ({ projectId }) => {
      if (!UUID.test(projectId)) throw notFound()
      return { projectId: projectId.toLowerCase() }
    },
    stringify: ({ projectId }) => ({ projectId }),
  },
  loader: ({ context: { queryClient, trpc }, params: { projectId } }) =>
    queryClient.ensureQueryData(trpc.projects.get.queryOptions({ id: projectId })),
  component: function Project() {
    const { projectId } = projectRoute.useParams()
    // Another project starts afresh.
    return <ProjectLayout key={projectId} projectId={projectId} />
  },
})

const projectIndexRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/',
  beforeLoad: ({ params: { projectId } }) => {
    throw redirect({
      to: '/projects/$projectId/$step',
      params: { projectId, step: 'data' },
      replace: true,
    })
  },
})

const stepRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '$step',
  params: {
    parse: ({ step }) => {
      if (!isStep(step)) throw notFound()
      return { step }
    },
    stringify: ({ step }) => ({ step }),
  },
  /** Which run's results to show. By default, the last finished one's. */
  validateSearch: ({ run }): { run?: string } =>
    typeof run === 'string' && UUID.test(run) ? { run } : {},
  component: function ProjectStep() {
    const { step } = stepRoute.useParams()
    const { run } = stepRoute.useSearch()
    if (step === 'data') return <DataStep />
    if (step === 'groups') return <GroupsStep />
    if (step === 'sales') return <SalesStep />
    if (step === 'evaluate') return <EvaluateStep />
    if (step === 'variables') return <VariablesStep />
    if (step === 'models') return <ModelsStep />
    return <ResultsStep runId={run} />
  },
})

const routeTree = rootRoute.addChildren([
  appRoute.addChildren([
    projectsRoute,
    newProjectRoute,
    projectRoute.addChildren([projectIndexRoute, stepRoute]),
  ]),
])

export function createAppRouter(api: Api, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context: api,
    ...(history && { history }),
    defaultPreload: 'intent',
    // TanStack Query alone decides whether data is fresh.
    defaultPreloadStaleTime: 0,
    defaultPendingComponent: () => <p>Loading…</p>,
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: NotFound,
  })
}

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    fullBleed?: boolean
  }
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
