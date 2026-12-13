# Orca Dot Net: unofficial .NET tools for Orca

**A Visual Studio-style .NET workflow, inside Orca.** Run, build, test, follow logs, manage packages, migrate databases and publish your .NET solutions without leaving the editor, and let your AI agents do the same.

> **Unofficial community plugin.** Orca Dot Net is an independent project. It is not affiliated with, sponsored by or endorsed by Microsoft or the .NET Foundation. ".NET", "Visual Studio", "Azure" and related names are trademarks of Microsoft Corporation and are used here only to describe what the plugin works with.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overview-light.png">
  <img alt="The Orca Dot Net panel: toolbar, Solution Explorer, Error List and the tool window tabs" src="docs/screenshots/overview-dark.png">
</picture>

If you know Visual Studio, you already know this panel: the toolbar, Solution Explorer, Error List, Output window and keyboard shortcuts work the way you expect.

- ▶ **Run any project in one click** (web APIs, Blazor, workers, console apps, Aspire, MAUI), with **Hot Reload**.
- 🔨 **Build, see every error** in a clickable Error List, and **send it to your agent** to fix.
- 🧪 **Test Explorer** with coverage, **NuGet** manager with vulnerability checks, **EF Core** migrations.
- 🚀 **Publish** with your existing Visual Studio profiles: folder, FTP, IIS, Docker registries and Azure.
- 📱 **MAUI on real devices**: pick an emulator or phone, pair over Wi-Fi with a QR code.
- 🌳 **Worktree-aware**: every worktree runs on its own ports, so you and your agents can run branches side by side.

---

## Contents

- [Solution Explorer and toolbar](#solution-explorer-and-toolbar)
- [Error List and Output](#error-list-and-output)
- [Processes](#processes)
- [Running Apps](#running-apps)
- [Endpoints and .http requests](#endpoints-and-http-requests)
- [Test Explorer](#test-explorer)
- [NuGet Package Manager](#nuget-package-manager)
- [Entity Framework Core](#entity-framework-core)
- [Environment, SDKs and secrets](#environment-sdks-and-secrets)
- [Scaffolding: new projects and references](#scaffolding-new-projects-and-references)
- [Containers and Aspire](#containers-and-aspire)
- [Publish](#publish)
- [Diagnostics: live counters, traces and dumps](#diagnostics-live-counters-traces-and-dumps)
- [MAUI, Android devices and wireless ADB](#maui-android-devices-and-wireless-adb)
- [Worktrees and AI agents](#worktrees-and-ai-agents)
- [Permissions: what Orca Dot Net accesses](#permissions-what-orca-dot-net-accesses)
- [Install](#install)
- [Changelog](#changelog)

---

## Solution Explorer and toolbar

Open any folder with a `.sln`, `.slnx` or project file and your solution appears, laid out like Visual Studio's.

- **Every project at a glance:** C#, F# and VB projects with their kind (Web API, Blazor, MAUI, Worker, Aspire, Test, Library…) and target frameworks. Solution folders, *Solution Items*, your *GitHub Workflows* and the rest of the workspace are all there.
- **Start what you need:** the green ▶ starts the startup project. Pick another project, a launch profile, *Multiple Startup Projects*, or a saved group of projects (API + frontend + worker in one click).
- **Hot Reload** (`dotnet watch`), **Run in Terminal**, **Stop**, **Stop All** and **Restart** right on the toolbar; Debug/Release and a target runtime apply to every run and build.
- **Stop All** ends every running instance of the workspace's apps, including copies started outside Orca Dot Net (a terminal, another IDE, a stuck process), with the `dotnet run` or `dotnet watch` above them. Right-click a project and choose **Stop all App Instances** to do the same for one project.
- **Live status:** running projects show a chip with their port; click it to open the app. Web and Blazor apps open in your browser as soon as they're listening, and an Aspire AppHost opens its dashboard.
- **Open in File Explorer** in the right-click menu of every file, folder, project and solution: a folder opens, a file is selected in its folder (Reveal in Finder on a Mac).
- **Favorites and startup projects** carry over to every worktree of the repository.
- **Keyboard-first:** F5 start, Shift+F5 stop, Ctrl+Shift+F5 restart, Ctrl+Shift+B build, Ctrl+; search.

## Error List and Output

Build, Rebuild, Clean, Restore and `dotnet format` for a project or the whole solution. Errors and warnings land in an **Error List** you can filter, search and sort; double-click a row to jump to the line. **Send to agent** hands the errors to your AI agent to fix.

The **Output** window streams a live log for every run, colour-coded by level, and understands ASP.NET Core logging, Serilog and JSON logs. Stack traces are grouped with their entry, and *Go To Location* opens the file a stack trace points at.

![The Output window with a live, colour-coded application log](docs/screenshots/output.png)

## Processes

Everything you started, in every worktree. **Scan** finds stray `dotnet` processes, and **Free port** stops whatever is holding a port, like that stuck `dotnet.exe` on 5001.

![The Processes window](docs/screenshots/processes.png)

## Running Apps

Every .NET app running on the machine, with the **TCP ports it listens on**, the project it belongs to (from any worktree), who started it, its memory and when it started. Click a port to open it, **Stop** any one app, or stop every instance of its project. Filter by name, pid or port, keep to this workspace, and show SDK commands and build servers when you want them.

## Endpoints and .http requests

Every web project's URLs, plus quick links to what actually answers: **Swagger UI**, **Scalar**, **OpenAPI** documents, health checks and the **Aspire dashboard**.

Pick a `.http` or `.rest` file and **send requests** straight from the panel, with environments (`http-client.env.json`), variables, dynamic values like `{{$guid}}`, and named requests that chain (log in, then reuse the token). Responses show status, timing, headers and pretty-printed JSON.

![Endpoints with the running API and its .http requests](docs/screenshots/endpoints.png)

## Test Explorer

All your tests in a tree (project → namespace → class → test) with pass, fail and skip icons and timings.

- **Run All**, run a single node, or **re-run just the failures**.
- Click a failed test to see its message and stack trace, and **go to** the failing assertion.
- Tick **Coverage** for line and branch coverage per assembly.
- **Send to agent** hands the failures to your AI agent.

![The Test Explorer with a failed test and coverage](docs/screenshots/tests.png)

## NuGet Package Manager

- **Installed:** every package across your projects, with a warning when projects disagree on a version.
- **Updates** and **Vulnerable:** find outdated packages and known vulnerabilities, with severity and advisory links. Update one project or all of them in one click.
- **Browse:** search every package source at once, including private feeds.
- **Sources:** add, edit, enable or disable feeds, with credentials for private feeds.
- Works with **Central Package Management** (`Directory.Packages.props`).

![The NuGet Package Manager showing updates and a vulnerable package](docs/screenshots/nuget.png)

## Entity Framework Core

See which migrations are applied and which are pending. **Add a migration**, **Update Database** (to the latest or to any migration), **Remove Last**, **Revert All**, or generate a **SQL script**. No `dotnet-ef` yet? One click installs it.

![EF Core migrations with applied and pending status](docs/screenshots/ef-core.png)

## Environment, SDKs and secrets

- Installed **SDKs and runtimes**, and which one your workspace uses. **Pin** an SDK in `global.json` with one click.
- The **HTTPS development certificate**, with *Trust*.
- Edit each launch profile's **environment variables**.
- **User secrets**: add, edit and remove them, masked until you choose to show them.

![The Environment window](docs/screenshots/environment.png)

## Scaffolding: new projects and references

Every installed `dotnet new` template, searchable. Pick one and its options appear as a form. Add the new project to your solution and reference it from existing projects in the same step. *References* manages project references and solution membership.

![The New Project window with dotnet new templates](docs/screenshots/scaffold.png)

## Containers and Aspire

- **Aspire:** run your AppHost, open its dashboard, and see the resources it declares (Redis, Postgres, databases, projects) with what each references and whether its container is up.
- **Docker Compose:** Up, Down, Restart, Build and Pull for each compose file.
- **Images:** build a Dockerfile with the right context, or publish a container straight from the .NET SDK.
- **Containers:** start, stop, restart and remove them, open published ports, and stream `docker logs` into the Output window.

![Containers and Aspire: AppHost resources, compose files and images](docs/screenshots/containers.png)

## Publish

Laid out like Visual Studio's Publish page, and it uses **Visual Studio's own `.pubxml` profiles**, so a profile made in one works in the other.

- **Targets:** Folder, FTP/FTPS, IIS Web Deploy and packages, Docker registries (Azure Container Registry, Docker Hub, any registry, local Docker), **Azure App Service**, **Azure Functions** and **Azure Container Apps**.
- A **New profile wizard** like Visual Studio's, plus **Import** of an Azure `.publishsettings` file.
- Single file, ReadyToRun, trimming, self-contained, and target runtime.
- **Generate a GitHub Actions workflow** that publishes the same way.
- **Open folder** on every profile opens its target folder in File Explorer: a Folder profile's destination, a package's folder, or for FTP, IIS, containers and Azure, the local folder the files are published to before they are uploaded.
- Passwords live in Orca's encrypted secrets, never in your profile files.

![The Publish window with a folder profile and its summary](docs/screenshots/publish.png)

## Diagnostics: live counters, traces and dumps

Pick a running app and watch **live charts**: CPU, memory, GC heap, allocations, thread pool, exceptions, active requests and request latency. Capture a **trace** (with Speedscope or Chromium output), a **memory dump** or a **GC heap dump** in one click. Missing tools install with one click too.

![Live counters for a running API](docs/screenshots/diagnostics.png)

## MAUI, Android devices and wireless ADB

When your startup project is a .NET MAUI app, the toolbar gets a **platform** picker (Android, iOS, Mac Catalyst, Windows) and a **device** picker, just like Visual Studio.

- **Run on Android** emulators and phones. The panel boots an emulator for you and streams your app's **logcat** into the Output window.
- **Devices window:** every connected phone and emulator; open an `adb shell`, view logcat, take a **screenshot**, or switch a USB phone to Wi-Fi.
- **Wireless debugging without the hassle:** scan a **QR code** from your phone's *Wireless debugging* settings and it pairs and connects by itself. A pairing code, a direct connection and USB → Wi-Fi work too.

![The Devices window with Android devices, emulators and a QR code for wireless pairing](docs/screenshots/devices.png)

## Worktrees and AI agents

- **Own ports per worktree:** each worktree of your repository runs on its own ports (+10, +20…), so `main` and two feature branches can all run at once without clashing. Aspire dashboards move too.
- **Run here:** start a project in another worktree without switching to it.
- **Agents that build and test (opt-in):** switch on the **agent bridge** for a worktree in the Worktrees window. Then `.orcanet/status.json` tells your AI agent what's running, what failed to build and which tests fail, and agents can ask the panel to build, test, start or stop projects by dropping a small request file in `.orcanet/requests/`. Results come back as structured JSON. The bridge is **off by default**, is switched on per worktree, and never runs a request file that Git tracks or that was already there when you switched it on. Building runs the repository's own MSBuild code, so only switch it on for repositories you trust.
- **Send failures to agent** (or turn on *Send crashes to the agent*) types the failing build, tests or crash straight into the agent's terminal.
- When an agent runs `dotnet build` or `dotnet test` in its own terminal, the errors still show up in your Error List.

![Worktrees with their port offsets, and the agent bridge](docs/screenshots/worktrees.png)

---

## Permissions: what Orca Dot Net accesses

Orca Dot Net runs as a trusted worker on your machine, with the Orca capabilities listed in `orca-plugin.json` (own storage, settings and secrets; workspace read and write; sending text to terminals; reading agent tool events; notifications). Beyond the workspace itself, here is everything it reads, writes, runs or contacts:

**Programs it starts** (only `execFile`/`spawn` with argument lists, never through a shell): `dotnet` and the .NET global tools you install from the panel (`dotnet-ef`, `dotnet-counters`, `dotnet-trace`, `dotnet-dump`, `dotnet-gcdump`); `docker`; `git` (to read worktrees and to check which `.orcanet/requests` files Git tracks); `adb` and the Android `emulator`, `xcrun` (MAUI); `curl` (FTP publish); `msdeploy` (IIS Web Deploy); the Azure CLI `az`; `powershell.exe` on Windows; your system's URL/file opener (`explorer`, `open`, `xdg-open`).

**Files outside the workspace**
- **NuGet configuration:** reads the workspace's and its parent folders' `nuget.config`, your user config (`%APPDATA%\NuGet\NuGet.Config` or `~/.nuget/NuGet/NuGet.Config`) and the machine-wide configs, to list package sources. When you browse a private feed on Windows, stored feed passwords are decrypted with Windows DPAPI through `powershell.exe` (the encrypted value is passed in an environment variable, never on the command line). Credentials are only used for the feed URL defined by the same config file that holds them (a workspace config can't borrow your user feed's password), only over HTTPS (plain HTTP only to `localhost`), and only to that feed's own host. When you save feed credentials, the password never goes on a command line: Windows stores it encrypted (DPAPI); on macOS and Linux NuGet can only store it in **clear text** in the chosen `nuget.config`, so Orca Dot Net refuses to put it in a workspace config (which could be committed) unless you tick an explicit warning.
- **User secrets:** reads and writes `%APPDATA%\Microsoft\UserSecrets\<id>\secrets.json` (Windows) or `~/.microsoft/usersecrets/<id>/secrets.json` (macOS/Linux) for the project you edit secrets of.
- **Temporary folders:** test results, EF Core scripts and the FTP upload configuration in the system temp folder, removed afterwards.

**Credentials**
- Publish passwords (FTP, Web Deploy, registries) live in Orca's encrypted plugin secrets, never in your profile files; registry passwords are passed to `docker login --password-stdin`.
- **Azure Container Registry:** reads a short-lived token with `az acr login --expose-token` when you publish to ACR.

**Processes**
- Lists processes to find running .NET apps and what holds a port: `Win32_Process` via PowerShell and `netstat` on Windows, `ps` and `lsof` on macOS/Linux.
- Stops processes you started, or that you ask it to stop (**Stop**, **Free port**, **Scan**): `taskkill` on Windows, `SIGTERM`/`SIGKILL` elsewhere.

**Writes into your workspace**
- `.orcanet/` (with a `.gitignore` of `*`, so Git ignores it): `diagnostics/` (traces and dumps you capture), `publish/` (FTP and Azure upload staging), and, only for worktrees where you switched the agent bridge on, `status.json`, `README.md`, `requests/` and `results/`.
- Files you ask for from the panel: `.pubxml` profiles, `global.json`, `launchSettings.json` variables, `nuget.config` sources, `.github/workflows/*.yml`, new projects and migrations.

**Network**
- NuGet feeds you configure (by default `api.nuget.org`) for search, versions and vulnerability data.
- Your `.http` requests, publish targets (FTP, IIS, container registries, Azure App Service/Kudu), and the apps you run on `localhost`.
- Nothing is sent anywhere else: no telemetry.

**Terminals and agents**
- Opens terminals for *Run in Terminal* and `adb shell`, and types text into an agent's terminal only when you click **Send to agent** (or turn on *Send crashes to the agent*).
- Reads the `agent.tool.after` hook to pick up `dotnet build`/`dotnet test` errors an agent saw in its own shell.

---

## Install

You need **Orca 1.4.274 or later** and the **.NET SDK**.

```sh
orca plugin install cmoussalli/OrcaPlugin-DotNet
```

The plugin runs .NET tools for you, so Orca asks you to approve its access the first time; re-run the command with the `--approve <fingerprint>` it prints. Then open the **Orca Dot Net** panel from Orca's sidebar.

### Settings

In Orca **Settings → Plugins → Orca Dot Net**:

| Setting | What it does |
|---|---|
| Project root override | Scan a fixed folder instead of the focused workspace. |
| Open web apps in the default browser on start | Open a web app's URL (or the Aspire dashboard) as soon as it's listening. On by default. |
| Notify when a project crashes | A desktop notification when a run crashes. On by default. |
| Agent bridge in .orcanet/ (opt-in) | Allow the agent bridge. **Off by default.** Each worktree must also be switched on in the Worktrees window (doing so turns this on too). |
| Send crashes to the agent | Type a crashed run's error into its worktree's agent. |
| Submit errors sent to an agent | Press Enter after sending errors to an agent, instead of leaving them for you to review. |
| Android SDK folder | Where `adb` and the emulator live, for MAUI. Empty finds it automatically. |

### Good to know

- Apps run without a debugger: you get their logs, not breakpoints.
- Links open in your default browser, not Orca's.
- iOS and Mac Catalyst need a Mac (simulators only); Windows apps need Windows.
- Publishing to Azure needs the Azure CLI, signed in (except imported Zip Deploy profiles).

## Changelog

### 0.7.2

- **Open in File Explorer** in the Solution Explorer's right-click menu for every file, folder, project and solution.
- **Open folder** on every publish profile, not just Folder profiles: it opens the profile's target folder, or the local publish output for profiles that upload (also under **More**).

### 0.7.1

- **Stop All** on the toolbar: stops every running instance of the workspace's apps, including copies started outside Orca Dot Net (a terminal, another IDE, a stuck process), together with the `dotnet run` or `dotnet watch` that launched them. The existing toolbar button that stops only the projects Orca Dot Net started is now called **Stop** (still Shift+F5).
- **Stop all App Instances** in a project's right-click menu in the Solution Explorer: stops every running instance of that project, wherever it was started. The solution's right-click menu has **Stop All App Instances** for the whole workspace.
- **Running Apps** window: lists every running .NET app with the ports it listens on, with a **Stop** button on each app and a button to stop every instance of its project.

## Development

```sh
orca plugin test .          # runs the tests (needs the .NET SDK)
orca plugin dev watch .     # loads this folder into Orca and reloads on changes
```

The screenshots use the panel's built-in sample data: bundle `src/vs/main.ts` with esbuild and open it in a browser with `?tool=<window>&theme=light|dark`.

## License

[MIT](LICENSE)
