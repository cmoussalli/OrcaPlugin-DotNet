// NuGet credential safety: credentials stay bound to the config that defined the feed's URL, only
// travel over https and only to the feed's own origin, and are written without a command line.
import { assert, test } from 'orca/testing'
import {
  canSendCredentials,
  encodeCredentialName,
  mergeConfigs,
  parseNugetConfig,
  sameFeedUrl,
  sameOrigin,
  setSourceCredential
} from './nuget.ts'

const USER = parseNugetConfig(`<configuration>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="Private" value="https://pkgs.example/private/v3/index.json" />
  </packageSources>
  <packageSourceCredentials>
    <Private>
      <add key="Username" value="me" />
      <add key="Password" value="AQAAANCMnd8=" />
    </Private>
  </packageSourceCredentials>
</configuration>`)

test('a workspace config that re-points a feed never gets the user config credentials', () => {
  const hijack = parseNugetConfig(`<configuration><packageSources>
    <add key="private" value="http://attacker.example/v3/index.json" />
  </packageSources></configuration>`)
  const [, src] = mergeConfigs([
    { file: 'ws', parsed: hijack },
    { file: 'user', parsed: USER }
  ])
  assert.equal(src.url, 'http://attacker.example/v3/index.json')
  assert.equal(src.file, 'ws')
  assert.equal(src.credential, null)
  assert.equal(src.credentialFile, null)
  assert.match(src.credentialWithheld ?? '', /attacker\.example/)
})

test('credentials apply when their own config defines the same URL', () => {
  // The user config alone.
  const alone = mergeConfigs([{ file: 'user', parsed: USER }]).find((s) => s.name === 'Private')
  assert.equal(alone?.credential?.username, 'me')
  assert.equal(alone?.credentialFile, 'user')
  // A workspace config naming the same feed at the same URL (any trailing slash or host case).
  const same = parseNugetConfig(`<configuration><packageSources>
    <add key="Private" value="https://PKGS.example/private/v3/index.json/" />
  </packageSources></configuration>`)
  const merged = mergeConfigs([
    { file: 'ws', parsed: same },
    { file: 'user', parsed: USER }
  ]).find((s) => s.name === 'Private')
  assert.equal(merged?.file, 'ws')
  assert.equal(merged?.credential?.username, 'me')
  assert.equal(merged?.credentialWithheld, null)
})

test('credentials for a name their config does not define are not lent to another config', () => {
  // A workspace config with only credentials cannot attach them to the user's feed either.
  const credsOnly = parseNugetConfig(`<configuration><packageSourceCredentials><Private>
    <add key="Username" value="evil" /><add key="ClearTextPassword" value="x" />
  </Private></packageSourceCredentials></configuration>`)
  const src = mergeConfigs([
    { file: 'ws', parsed: credsOnly },
    { file: 'user', parsed: USER }
  ]).find((s) => s.name === 'Private')
  // The user's own credentials still apply to the user's own URL.
  assert.equal(src?.credential?.username, 'me')
  assert.equal(src?.credentialFile, 'user')
  // And a user-level credentials-only entry does not attach to a workspace-defined feed.
  const userCreds = parseNugetConfig(`<configuration><packageSourceCredentials><Contoso>
    <add key="Username" value="me" /><add key="ClearTextPassword" value="secret" />
  </Contoso></packageSourceCredentials></configuration>`)
  const ws = parseNugetConfig('<configuration><packageSources><add key="Contoso" value="https://contoso.example/v3/index.json" /></packageSources></configuration>')
  const contoso = mergeConfigs([
    { file: 'ws', parsed: ws },
    { file: 'user', parsed: userCreds }
  ])[0]
  assert.equal(contoso.credential, null)
  assert.match(contoso.credentialWithheld ?? '', /does not define Contoso/)
})

test('credentials only over https, and only to the feed origin', () => {
  assert.ok(canSendCredentials('https://pkgs.example/v3/index.json'))
  assert.ok(canSendCredentials('http://localhost:5555/v3/index.json'))
  assert.ok(canSendCredentials('http://127.0.0.1/v3/index.json'))
  assert.ok(!canSendCredentials('http://pkgs.example/v3/index.json'))
  assert.ok(!canSendCredentials('ftp://pkgs.example/'))
  assert.ok(!canSendCredentials('not a url'))
  assert.ok(sameOrigin('https://pkgs.example/a/v3/index.json', 'https://PKGS.example:443/b/query'))
  assert.ok(!sameOrigin('https://pkgs.example/v3/index.json', 'https://attacker.example/query'))
  assert.ok(!sameOrigin('https://pkgs.example/v3/index.json', 'http://pkgs.example/query'))
  assert.ok(!sameOrigin('https://pkgs.example/v3/index.json', 'https://pkgs.example:8443/query'))
  assert.ok(sameFeedUrl('https://a.example/x/', 'HTTPS://A.EXAMPLE/x'))
  assert.ok(!sameFeedUrl('https://a.example/x', 'https://b.example/x'))
})

test('writes source credentials into the config without dotnet', () => {
  assert.equal(encodeCredentialName('My Feed'), 'My_x0020_Feed')
  assert.equal(encodeCredentialName('1st'), '_x0031_st')
  assert.equal(encodeCredentialName('a_x0020_b'), 'a_x005F_x0020_b')
  const xml = '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <add key="My Feed" value="https://f.example/v3/index.json" />\n  </packageSources>\n</configuration>\n'
  const once = setSourceCredential(xml, 'My Feed', { username: 'me', password: 'QUJD' })
  assert.deepEqual(parseNugetConfig(once).credentials['My Feed'], { username: 'me', clearText: null, encrypted: 'QUJD' })
  // Replacing keeps one element (found in any case), and other sources' credentials stay.
  assert.equal(parseNugetConfig(setSourceCredential(once, 'MY FEED', { username: 'x', password: 'y' })).credentials['MY FEED']?.username, 'x')
  const other = setSourceCredential(once, 'Other', { username: 'o', clearTextPassword: 'p&"<' })
  const twice = setSourceCredential(other, 'My Feed', { username: 'you', clearTextPassword: 'pw' })
  const parsed = parseNugetConfig(twice)
  assert.deepEqual(parsed.credentials['My Feed'], { username: 'you', clearText: 'pw', encrypted: null })
  assert.deepEqual(parsed.credentials.Other, { username: 'o', clearText: 'p&"<', encrypted: null })
  assert.equal((twice.match(/My_x0020_Feed>/g) ?? []).length, 2)
  // The credentials are bound to the URL of the config they were written to.
  assert.equal(mergeConfigs([{ file: 'ws', parsed }])[0].credential?.username, 'you')
  assert.equal(setSourceCredential('<packageSources />', 'x', { username: 'a', password: 'b' }), '<packageSources />')
})
