# app

The site: providers, router and pages. It may import from every other folder; none imports from it.

- `router.tsx`: `/`, `/:owner/:repo` and a 404 for anything else.
- `pages/`: one component per page.
- `site/`: the header, footer and layout shared by the public pages.
- `session/`: who is signed in (`GET /api/me`), signing in and out.
- `city/`: fetching a repository's city and the card shown while it comes.
- `routes/`: repository names in the address, in-place navigation, tab titles and focus.
