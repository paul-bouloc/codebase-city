# app

The site: providers, router and pages. It may import from every other folder; none imports from it.

- `router.tsx`: `/`, `/privacy`, `/account`, `/admin/*`, `/:owner/:repo` and a 404 for anything else.
- `pages/`: one component per page.
- `site/`: the header, footer and layout shared by the public pages, and the paths they link to.
- `session/`: who is signed in (`GET /api/me`), signing in and out.
- `privacy/`: the privacy page, what the site keeps, word for word.
- `account/`: the account page (`/account`): profile, today's quota, the analyses the user
  launched, ten at a time (`GET /api/me/analyses`), and deleting the account (`DELETE /api/me`).
  Signed out, it goes home, never off to GitHub on its own.
- `home/`: the home page: its field (reading a pasted repository, asking the server), the
  capture of a city beside the hero, the three steps.
- `repo/`: a repository's description from the server (`GET /api/repos`), as one query that
  any page describing a repository shares, the branch note the home page passes on, and the
  failed build the account's history passes on.
- `build/`: the Build page, for a repository without a city: its details, the panel that
  builds it or says why not (`POST /api/analyses`), and a build kept across signing in again.
- `progress/`: a build under way, followed live (`GET /api/analyses/{id}/events`): its steps,
  how it ended and what to do next, beside the example city rising, then the city just built.
- `city/`: fetching a repository's city and the card shown while it comes.
- `admin/`: the admin (`/admin`), loaded apart from the public site. The server says who may
  see it (`GET /api/admin/me`); anyone else gets the public 404. Its frame, the audit log
  (`GET /api/admin/audit`), filtered and paged by the server, and the settings
  (`/api/admin/settings`), checked by the form and again by the server. The return time of
  maintenance is typed on the admin's clock and sent as the next such instant, in UTC.
- `routes/`: repository names in the address, in-place navigation, tab titles and focus.
