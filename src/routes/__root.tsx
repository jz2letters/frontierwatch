import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import type { ReactNode } from 'react'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Frontierwatch' },
      {
        name: 'description',
        content:
          'A collaborative, AI-native research institute and platform that tracks frontier AI developments, publishes findings, and issues alerts on major shifts.',
      },
    ],
    links: [{ rel: 'icon', type: 'image/svg+xml', sizes: 'any', href: '/logo.svg' }],
  }),
  shellComponent: RootDocument,
  notFoundComponent: () => null,
})

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}

