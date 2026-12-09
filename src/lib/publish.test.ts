// Tests for 14. Publish: .pubxml reading and writing, targets, dotnet publish arguments, Azure
// .publishsettings, FTP upload lists, GitHub Actions workflows and the zip writer.
import { assert, test } from 'orca/testing'
import {
  azureTargetOf,
  containerArgs,
  containerOf,
  curlFtpConfig,
  defaultProfileName,
  dotnetVersionOf,
  folderKey,
  ftpTarget,
  githubWorkflow,
  joinPath,
  needsPassword,
  newProfileProperties,
  parsePubxml,
  parsePublishSettings,
  profilesFromPublishSettings,
  publishArgs,
  publishTarget,
  resolveFolder,
  resourceIdOf,
  validProfileName,
  writePubxml
} from './publish.ts'
import { crc32, unzip, zip } from './zip.ts'

// What Visual Studio 2022 writes for a web project's folder profile.
const VS_FOLDER = `<?xml version="1.0" encoding="utf-8"?>
<!--
https://go.microsoft.com/fwlink/?LinkID=208121.
-->
<Project>
  <PropertyGroup>
    <DeleteExistingFiles>false</DeleteExistingFiles>
    <ExcludeApp_Data>false</ExcludeApp_Data>
    <LaunchSiteAfterPublish>true</LaunchSiteAfterPublish>
    <LastUsedBuildConfiguration>Release</LastUsedBuildConfiguration>
    <LastUsedPlatform>Any CPU</LastUsedPlatform>
    <PublishProvider>FileSystem</PublishProvider>
    <PublishUrl>bin\\Release\\net8.0\\publish\\</PublishUrl>
    <WebPublishMethod>FileSystem</WebPublishMethod>
    <_TargetId>Folder</_TargetId>
    <SiteUrlToLaunchAfterPublish />
    <TargetFramework>net8.0</TargetFramework>
    <ProjectGuid>6f1a7c9e-0000-4000-8000-000000000001</ProjectGuid>
    <SelfContained>false</SelfContained>
  </PropertyGroup>
  <!-- <PropertyGroup><PublishUrl>commented out</PublishUrl></PropertyGroup> -->
  <PropertyGroup Condition="'$(Configuration)' == 'Debug'">
    <PublishUrl>debug-only</PublishUrl>
  </PropertyGroup>
</Project>
`

test('reads a Visual Studio .pubxml, skipping comments and conditioned groups', () => {
  const p = parsePubxml(VS_FOLDER)
  assert.equal(p.PublishUrl, 'bin\\Release\\net8.0\\publish\\')
  assert.equal(p.SiteUrlToLaunchAfterPublish, '')
  assert.equal(p.TargetFramework, 'net8.0')
  assert.equal(p._TargetId, 'Folder')
  assert.equal(publishTarget(p), 'folder')
  assert.equal(folderKey(p), 'PublishUrl')
})

test('writes properties back in place, keeping everything else of the file', () => {
  const out = writePubxml(VS_FOLDER, { RuntimeIdentifier: 'linux-x64', SelfContained: 'true', DeleteExistingFiles: '', PublishUrl: 'C:\\out\\<app>\\' })
  assert.match(out, /<!-- <PropertyGroup><PublishUrl>commented out<\/PublishUrl><\/PropertyGroup> -->/)
  assert.match(out, /<PublishUrl>debug-only<\/PublishUrl>/)
  assert.match(out, /^    <SelfContained>true<\/SelfContained>$/m)
  assert.match(out, /^    <RuntimeIdentifier>linux-x64<\/RuntimeIdentifier>\n  <\/PropertyGroup>/m)
  assert.ok(!out.includes('DeleteExistingFiles'))
  assert.match(out, /<PublishUrl>C:\\out\\&lt;app&gt;\\<\/PublishUrl>/)
  const back = parsePubxml(out)
  assert.equal(back.PublishUrl, 'C:\\out\\<app>\\')
  assert.equal(back.RuntimeIdentifier, 'linux-x64')
  assert.equal(back.ProjectGuid, '6f1a7c9e-0000-4000-8000-000000000001')
  // Unchanged input gives the same file.
  assert.equal(writePubxml(VS_FOLDER, {}), VS_FOLDER)
})

test('keeps CRLF line ends and writes a new file in Visual Studio layout', () => {
  const crlf = VS_FOLDER.replace(/\n/g, '\r\n')
  const out = writePubxml(crlf, { PublishSingleFile: 'true' })
  assert.match(out, /\r\n    <PublishSingleFile>true<\/PublishSingleFile>\r\n  <\/PropertyGroup>/)
  assert.ok(!/[^\r]\n/.test(out))
  const fresh = writePubxml(null, { PublishDir: 'out\\', SelfContained: '', _TargetId: 'Folder' })
  assert.match(fresh, /^<\?xml version="1\.0" encoding="utf-8"\?>/)
  assert.deepEqual(parsePubxml(fresh), { PublishDir: 'out\\', _TargetId: 'Folder' })
})

test('recognizes the targets of profiles Visual Studio and Orca Dot Net write', () => {
  assert.equal(publishTarget({ WebPublishMethod: 'MSDeploy', MSDeployServiceURL: 'x' }), 'webdeploy')
  assert.equal(publishTarget({ WebPublishMethod: 'Package' }), 'package')
  assert.equal(publishTarget({ WebPublishMethod: 'FTP' }), 'ftp')
  assert.equal(publishTarget({ PublishProtocol: 'FileSystem', PublishDir: 'x' }), 'folder')
  assert.equal(publishTarget({ WebPublishMethod: 'Container', _TargetId: 'DockerHub' }), 'container')
  assert.equal(publishTarget({ WebPublishMethod: 'ZipDeploy', _TargetId: 'AzureWebAppLinux' }), 'azure-webapp')
  assert.equal(publishTarget({ WebPublishMethod: 'ZipDeploy', _TargetId: 'AzureFunctions' }), 'azure-functions')
  assert.equal(publishTarget({ WebPublishMethod: 'Container', ResourceId: '/subscriptions/s/resourceGroups/rg/providers/Microsoft.App/containerApps/api' }), 'azure-containerapp')
  assert.equal(publishTarget({ Something: 'else' }), 'other')
  for (const t of ['folder', 'ftp', 'webdeploy', 'package', 'container', 'azure-webapp', 'azure-functions', 'azure-containerapp'] as const) {
    const props = newProfileProperties(t, { kind: 'web', tfm: 'net8.0', projectName: 'Demo.Api', variant: 'linux' })
    assert.equal(publishTarget(props), t, `a new ${t} profile reads back as ${t}`)
  }
  assert.equal(publishTarget(newProfileProperties('folder', { kind: 'console', tfm: 'net8.0', projectName: 'Cli' })), 'folder')
})

test('resolves the folder a profile publishes to', () => {
  assert.equal(joinPath('C:\\src\\Api', 'bin\\Release\\..\\Debug\\publish\\'), 'C:\\src\\Api\\bin\\Debug\\publish')
  assert.equal(joinPath('/home/me/api', 'bin\\Release\\net8.0\\publish\\'), '/home/me/api/bin/Release/net8.0/publish')
  assert.equal(joinPath('C:\\src\\Api', 'D:\\drop'), 'D:\\drop')
  assert.equal(joinPath('C:\\src\\Api', '\\\\server\\share\\app'), '\\\\server\\share\\app')
  assert.equal(resolveFolder({ RuntimeIdentifier: 'win-x64' }, 'C:\\src\\Api', 'net8.0'), 'C:\\src\\Api\\bin\\Release\\net8.0\\win-x64\\publish')
  assert.equal(resolveFolder({ PublishDir: '$(MSBuildProjectDirectory)\\..\\drop\\$(Configuration)', Configuration: 'Debug' }, 'C:\\src\\Api', 'net8.0'), 'C:\\src\\drop\\Debug')
})

test('builds dotnet publish arguments for the SDK and for staging', () => {
  const props = { Configuration: 'Release', TargetFramework: 'net8.0', RuntimeIdentifier: 'linux-x64', WebPublishMethod: 'MSDeploy' }
  assert.deepEqual(publishArgs({ project: 'C:\\a\\Api.csproj', profileFile: 'C:\\a\\P.pubxml', properties: props, mode: 'native' }), [
    'publish',
    'C:\\a\\Api.csproj',
    '-p:PublishProfile=C:\\a\\P.pubxml',
    '-c',
    'Release',
    '-f',
    'net8.0',
    '-r',
    'linux-x64',
    '-nologo',
    '--property:GenerateFullPaths=true'
  ])
  const staged = publishArgs({ project: 'Api.csproj', profileFile: 'P.pubxml', properties: { LastUsedBuildConfiguration: 'Debug' }, mode: 'stage', publishDir: 'C:\\out\\' })
  assert.deepEqual(staged.slice(3), ['-c', 'Debug', '-p:WebPublishMethod=', '-p:PublishDir=C:\\out/', '-nologo', '--property:GenerateFullPaths=true'])
})

test('reads container settings from the SDK names or Visual Studio names', () => {
  const vs = containerOf({ RegistryUrl: 'https://demoacr.azurecr.io', PublishImageTag: 'v2', ContainerPublishMethod: 'DockerDesktop' }, 'Demo.Api')
  assert.deepEqual(vs, { registry: 'demoacr.azurecr.io', repository: 'demo.api', tags: ['v2'], method: 'dockerfile' })
  const sdk = containerOf({ ContainerRegistry: 'ghcr.io', ContainerRepository: 'me/api', ContainerImageTags: 'latest;1.2' }, 'Demo.Api')
  assert.deepEqual(containerArgs(sdk), ['-p:ContainerRegistry=ghcr.io', '-p:ContainerRepository=me/api', '-p:ContainerImageTags=latest%3B1.2'])
  assert.equal(needsPassword('container', { UserName: 'me' }), true)
  assert.equal(needsPassword('container', {}), false)
  assert.equal(needsPassword('folder', { UserName: 'me' }), false)
})

test('reads and writes the Azure app of a profile', () => {
  const t = azureTargetOf({ ResourceId: '/subscriptions/1234/resourceGroups/web-rg/providers/Microsoft.Web/sites/demo-api/slots/staging' })
  assert.deepEqual(t, { subscription: '1234', resourceGroup: 'web-rg', name: 'demo-api', slot: 'staging' })
  assert.equal(resourceIdOf('site', t), '/subscriptions/1234/resourceGroups/web-rg/providers/Microsoft.Web/sites/demo-api/slots/staging')
  const typed = resourceIdOf('site', { subscription: null, resourceGroup: 'rg', name: 'app', slot: null })
  assert.deepEqual(azureTargetOf({ ResourceId: typed }), { subscription: null, resourceGroup: 'rg', name: 'app', slot: null })
  assert.equal(azureTargetOf({ PublishUrl: 'https://legacy.scm.azurewebsites.net/' }).name, 'legacy')
})

const SETTINGS = `<publishData>
  <publishProfile profileName="demo-api - Web Deploy" publishMethod="MSDeploy" publishUrl="demo-api.scm.azurewebsites.net:443" msdeploySite="demo-api" userName="$demo-api" userPWD="s3cr&amp;t" destinationAppUrl="https://demo-api.azurewebsites.net" SQLServerDBConnectionString="" />
  <publishProfile profileName="demo-api - FTP" publishMethod="FTP" publishUrl="ftps://waws-prod.ftp.azurewebsites.windows.net/site/wwwroot" ftpPassiveMode="True" userName="demo-api\\$demo-api" userPWD="s3cr&amp;t" destinationAppUrl="https://demo-api.azurewebsites.net" />
  <publishProfile profileName="demo-api - Zip Deploy" publishMethod="ZipDeploy" publishUrl="demo-api.scm.azurewebsites.net:443" userName="$demo-api" userPWD="s3cr&amp;t" destinationAppUrl="https://demo-api.azurewebsites.net" />
  <publishProfile profileName="demo-api - ReadOnly - FTP" publishMethod="FTP" publishUrl="ftps://x/site/wwwroot" userName="r" userPWD="r" />
</publishData>`

test('imports an Azure .publishsettings as Web Deploy, FTP and Zip Deploy profiles', () => {
  const entries = parsePublishSettings(SETTINGS)
  assert.equal(entries.length, 4)
  assert.equal(entries[0].password, 's3cr&t')
  const profiles = profilesFromPublishSettings(entries)
  assert.deepEqual(profiles.map((p) => p.name), ['demo-api - Web Deploy', 'demo-api - FTP', 'demo-api - Zip Deploy'])
  assert.deepEqual(profiles.map((p) => publishTarget(p.properties)), ['webdeploy', 'ftp', 'azure-webapp'])
  assert.equal(profiles[0].properties.MSDeployServiceURL, 'demo-api.scm.azurewebsites.net:443')
  assert.equal(profiles[0].properties.DeployIisAppPath, 'demo-api')
  assert.equal(profiles[2].properties.PublishUrl, 'https://demo-api.scm.azurewebsites.net/')
  assert.equal(azureTargetOf(profiles[2].properties).name, 'demo-api')
  assert.ok(profiles.every((p) => p.password === 's3cr&t' && !Object.values(p.properties).includes('s3cr&t')), 'passwords never go into the profile')
})

test('turns an FTP server and site path into upload URLs', () => {
  assert.deepEqual(ftpTarget('ftps://waws.ftp.azurewebsites.windows.net/site/wwwroot'), {
    base: 'ftp://waws.ftp.azurewebsites.windows.net/site/wwwroot/',
    tls: true,
    display: 'ftps://waws.ftp.azurewebsites.windows.net/site/wwwroot'
  })
  assert.equal(ftpTarget('example.com:2121', '\\my site\\app')?.base, 'ftp://example.com:2121/my%20site/app/')
  assert.equal(ftpTarget(''), null)
  const config = curlFtpConfig({
    base: 'ftp://h/site/',
    files: [{ local: 'C:\\stage\\wwwroot\\a b.css', rel: 'wwwroot/a b.css' }],
    user: 'domain\\me',
    password: 'p"w',
    tls: true,
    passive: false
  })
  assert.match(config, /^user = "domain\\\\me:p\\"w"$/m)
  assert.match(config, /^upload-file = "C:\\\\stage\\\\wwwroot\\\\a b\.css"$/m)
  assert.match(config, /^url = "ftp:\/\/h\/site\/wwwroot\/a%20b\.css"$/m)
  assert.match(config, /^ssl-reqd$/m)
  assert.match(config, /^ftp-port = "-"$/m)
})

test('names new profiles like Visual Studio and checks names', () => {
  assert.equal(defaultProfileName('folder', []), 'FolderProfile')
  assert.equal(defaultProfileName('folder', ['folderprofile', 'FolderProfile1']), 'FolderProfile2')
  assert.ok(validProfileName('demo-api - Web Deploy'))
  assert.ok(!validProfileName('a/b'))
  assert.ok(!validProfileName('trailing.'))
  assert.ok(!validProfileName(' padded'))
})

test('writes a GitHub Actions workflow for each kind of target', () => {
  const base = { profileName: 'P', profileRel: 'src/Api/Properties/PublishProfiles/P.pubxml', projectName: 'Demo.Api', projectRel: 'src/Api/Demo.Api.csproj', tfm: 'net8.0' }
  const folder = githubWorkflow({ ...base, target: 'folder', properties: { RuntimeIdentifier: 'win-x64', SelfContained: 'true', PublishSingleFile: 'true' } })
  assert.match(folder, /runs-on: windows-latest/)
  assert.match(folder, /dotnet-version: \$\{\{ env\.DOTNET_VERSION \}\}/)
  assert.match(folder, /DOTNET_VERSION: 8\.0\.x/)
  assert.match(folder, /-r win-x64 --self-contained true -p:PublishSingleFile=true/)
  assert.match(folder, /actions\/upload-artifact@v4/)
  const app = githubWorkflow({ ...base, target: 'azure-webapp', properties: { ResourceId: '/subscriptions/s/resourceGroups/rg/providers/Microsoft.Web/sites/demo/slots/qa' } })
  assert.match(app, /azure\/webapps-deploy@v3/)
  assert.match(app, /app-name: "demo"\n {10}slot-name: "qa"/)
  const image = githubWorkflow({ ...base, target: 'container', properties: { ContainerRegistry: 'ghcr.io', ContainerRepository: 'me/api', ContainerImageTags: 'latest;1.0' } })
  assert.match(image, /docker\/login-action@v3/)
  assert.match(image, /-t:PublishContainer '-p:ContainerRegistry=ghcr\.io' '-p:ContainerRepository=me\/api' '-p:ContainerImageTags=latest;1\.0'/)
  assert.ok(!/^\s+- name: Publish$/m.test(image), 'container workflows publish the image only')
  assert.equal(dotnetVersionOf('net10.0-windows'), '10.0.x')
  assert.equal(dotnetVersionOf('netcoreapp3.1'), '3.1.x')
})

test('zips files that unzip to the same bytes, names and permissions', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926)
  const big = new TextEncoder().encode('hello world '.repeat(2000))
  const entries = [
    { name: 'web.config', data: new TextEncoder().encode('<configuration />') },
    { name: 'wwwroot/css/site.css', data: big },
    { name: 'Demo.Api', data: new Uint8Array([0x7f, 0x45, 0x4c, 0x46]), mode: 0o755 },
    { name: 'empty.txt', data: new Uint8Array(0) },
    { name: 'ünïcode/naïve.txt', data: new TextEncoder().encode('ok') }
  ]
  const archive = zip(entries)
  assert.ok(archive.length < big.length, 'repetitive files are deflated')
  const back = unzip(archive)
  assert.deepEqual(back.map((e) => e.name), entries.map((e) => e.name))
  for (let i = 0; i < entries.length; i++) assert.deepEqual([...back[i].data], [...entries[i].data], entries[i].name)
  assert.equal(back[2].mode, 0o755)
  assert.equal(back[0].mode, 0o644)
})

test('refuses curl config values with line breaks and FTP hosts with odd characters', () => {
  const o = { base: 'ftp://h/', files: [{ local: 'C:\a.txt', rel: 'a.txt' }], password: 'pw', tls: false, passive: true }
  assert.throws(() => curlFtpConfig({ ...o, user: 'me\nurl = "ftp://evil/"' }))
  assert.throws(() => curlFtpConfig({ ...o, user: 'me', password: 'p\rw' }))
  assert.throws(() => curlFtpConfig({ ...o, user: 'me\0' }))
  assert.throws(() => curlFtpConfig({ ...o, user: 'me', files: [{ local: 'C:\a\n.txt', rel: 'a.txt' }] }))
  assert.equal(ftpTarget('ftp://h"ost/'), null)
  assert.equal(ftpTarget('ftp://user:pw@host/'), null)
  assert.equal(ftpTarget('ftp://[fe80::1]:21/site')?.base, 'ftp://[fe80::1]:21/site/')
})

test('quotes profile values in generated workflows', () => {
  const evil = 'x"\n  evil: ${{ secrets.TOKEN }}\'; curl evil #'
  const yaml = githubWorkflow({
    profileName: evil,
    profileRel: 'p.pubxml',
    projectName: 'Api',
    projectRel: `src/${evil}.csproj`,
    tfm: 'net8.0',
    target: 'azure-containerapp',
    properties: { RuntimeIdentifier: "linux-x64'; id; '", ResourceId: `/subscriptions/s/resourceGroups/${evil}/providers/Microsoft.App/containerApps/${evil}`, ContainerRegistry: 'my.azurecr.io' }
  })
  assert.ok(!yaml.includes('${{ secrets.TOKEN'), 'no expression from the profile survives')
  assert.ok(!/^\s+evil:/m.test(yaml), 'no YAML key injected')
  assert.ok(!yaml.includes('env.PROJECT'), 'run steps read the project from the environment')
  for (const line of yaml.split('\n').filter((l) => /^\s+run: /.test(l))) assert.match(line, /^\s+run: ".*"$/)
})
