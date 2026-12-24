import { describe, expect, it } from 'vitest'
import { localDestination } from './local-link'

const HERE = new URL('https://city.example/pallets/flask#file=src/app.py')

describe('localDestination', () => {
  it('takes the pages of the site', () => {
    expect(localDestination('/', HERE)).toBe('/')
    expect(localDestination('/expressjs/express?x=1#y', HERE)).toBe('/expressjs/express?x=1#y')
    expect(localDestination('https://city.example/a/b', HERE)).toBe('/a/b')
    expect(localDestination('/pallets/flask', HERE)).toBe('/pallets/flask')
  })

  it('takes the sections of the home page, from there too', () => {
    expect(localDestination('/#gallery', HERE)).toBe('/#gallery')
    expect(localDestination('/#gallery', new URL('https://city.example/'))).toBe('/#gallery')
  })

  it('leaves the rest to the browser', () => {
    expect(localDestination('https://github.com/pallets/flask', HERE)).toBeNull()
    expect(localDestination('/api/auth/github?return_to=%2F', HERE)).toBeNull()
    expect(localDestination('/dev/city.html', HERE)).toBeNull()
    expect(localDestination('#folder=src', HERE)).toBeNull()
    expect(localDestination('http://[bad', HERE)).toBeNull()
  })
})
