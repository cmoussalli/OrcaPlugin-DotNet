// Minimal typings for the Node built-ins the worker uses, so `npx tsc -p .` type-checks without
// shipping @types/node inside the plugin. Orca runs the worker on real Node; only types live here.

declare module 'node:child_process' {
  interface Readable {
    on(event: 'data', listener: (chunk: string) => void): this
    setEncoding(encoding: string): this
  }
  interface Writable {
    write(chunk: string): boolean
    end(): void
    on(event: 'error', listener: (error: Error) => void): this
  }
  export interface ChildProcess {
    readonly pid?: number
    readonly exitCode: number | null
    readonly stdout: Readable | null
    readonly stderr: Readable | null
    readonly stdin: Writable | null
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): this
    on(event: 'close', listener: (code: number | null, signal: string | null) => void): this
    on(event: 'error', listener: (error: Error) => void): this
    kill(signal?: string | number): boolean
    unref(): void
  }
  export type SpawnOptions = {
    cwd?: string
    env?: Record<string, string | undefined>
    windowsHide?: boolean
    windowsVerbatimArguments?: boolean
    detached?: boolean
    shell?: boolean
    stdio?: ('pipe' | 'ignore' | 'inherit')[] | 'pipe' | 'ignore'
  }
  export function spawn(command: string, args: readonly string[], options?: SpawnOptions): ChildProcess
  export function execFile(
    file: string,
    args: readonly string[],
    options: { windowsHide?: boolean; windowsVerbatimArguments?: boolean; maxBuffer?: number; timeout?: number; encoding?: 'utf8'; env?: Record<string, string | undefined> },
    callback: (error: (Error & { code?: number | string }) | null, stdout: string, stderr: string) => void
  ): ChildProcess
  export function execFile(
    file: string,
    args: readonly string[],
    options: { windowsHide?: boolean; maxBuffer?: number; timeout?: number; encoding: 'buffer' },
    callback: (error: (Error & { code?: number | string }) | null, stdout: Buffer, stderr: Buffer) => void
  ): ChildProcess
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readlinkSync(path: string): string
}

declare module 'node:fs/promises' {
  export interface Dirent {
    name: string
    isFile(): boolean
    isDirectory(): boolean
    isSymbolicLink(): boolean
  }
  export interface Stats {
    isFile(): boolean
    isDirectory(): boolean
    isSymbolicLink(): boolean
    mtimeMs: number
    size: number
  }
  export interface FileHandle {
    read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
    close(): Promise<void>
  }
  export function open(path: string, flags: 'r'): Promise<FileHandle>
  export function readFile(path: string): Promise<Buffer>
  export function rename(from: string, to: string): Promise<void>
  export function unlink(path: string): Promise<void>
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>
  export function readdir(path: string, options?: { recursive?: boolean }): Promise<string[]>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function writeFile(path: string, data: string | Uint8Array, encoding?: 'utf8'): Promise<void>
  export function stat(path: string): Promise<Stats>
  export function lstat(path: string): Promise<Stats>
  export function access(path: string): Promise<void>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  export function mkdtemp(prefix: string): Promise<string>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
}

interface Buffer extends Uint8Array {
  toString(encoding?: 'utf8' | 'base64'): string
}
declare const Buffer: {
  from(text: string, encoding?: 'utf8'): Buffer
  alloc(size: number): Buffer
  concat(chunks: readonly Uint8Array[]): Buffer
}

declare module 'node:http' {
  export interface IncomingMessage {
    readonly statusCode?: number
    readonly statusMessage?: string
    readonly headers: Record<string, string | string[] | undefined>
    readonly rawHeaders: string[]
    on(event: 'data', listener: (chunk: Buffer) => void): this
    on(event: 'end', listener: () => void): this
    on(event: 'error', listener: (error: Error) => void): this
  }
  export interface ClientRequest {
    on(event: 'timeout', listener: () => void): this
    on(event: 'error', listener: (error: Error & { code?: string }) => void): this
    write(chunk: Uint8Array | string): boolean
    end(): void
    destroy(error?: Error): void
  }
  export type RequestOptions = {
    method?: string
    headers?: Record<string, string>
    timeout?: number
    rejectUnauthorized?: boolean
  }
  export function request(url: URL, options: RequestOptions, callback: (res: IncomingMessage) => void): ClientRequest
  const http: { request: typeof request }
  export default http
}

declare module 'node:https' {
  import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http'
  export function request(url: URL, options: RequestOptions, callback: (res: IncomingMessage) => void): ClientRequest
  const https: { request: typeof request }
  export default https
}

declare module 'node:zlib' {
  const zlib: {
    gunzipSync(buffer: Uint8Array): Buffer
    inflateSync(buffer: Uint8Array): Buffer
    brotliDecompressSync(buffer: Uint8Array): Buffer
    deflateRawSync(buffer: Uint8Array): Buffer
    inflateRawSync(buffer: Uint8Array): Buffer
  }
  export default zlib
}

declare module 'node:path' {
  export const sep: string
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function dirname(path: string): string
  export function basename(path: string, suffix?: string): string
  export function extname(path: string): string
  export function relative(from: string, to: string): string
  export function isAbsolute(path: string): boolean
  export function normalize(path: string): string
  const path: {
    sep: string
    join: typeof join
    resolve: typeof resolve
    dirname: typeof dirname
    basename: typeof basename
    extname: typeof extname
    relative: typeof relative
    isAbsolute: typeof isAbsolute
    normalize: typeof normalize
  }
  export default path
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
  export function cpus(): unknown[]
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}

declare const process: {
  readonly platform: string
  readonly env: Record<string, string | undefined>
  readonly pid: number
  kill(pid: number, signal?: string | number): true
}

