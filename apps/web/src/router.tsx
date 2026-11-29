import { createRouter } from '@tanstack/react-router'
import { RouteLoadError } from './components/route-error'
import { routeTree } from './routeTree.gen'

// Called once per request on the server and once on the client, so no state
// leaks between SSR requests.
export function getRouter() {
  return createRouter({
    routeTree,
    defaultErrorComponent: RouteLoadError,
    scrollRestoration: true,
    defaultPreload: 'intent',
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
