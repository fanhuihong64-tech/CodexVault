export interface LanzouCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
}

export interface LanzouFolder {
  id: string;
  name: string;
}

export interface LanzouFile {
  id: string;
  name: string;
  time?: string;
  size?: string;
}

export type LanzouErrorKind = 'auth' | 'network' | 'api' | 'format' | 'challenge';

export class LanzouError extends Error {
  readonly kind: LanzouErrorKind;
  constructor(message: string, kind: LanzouErrorKind) {
    super(message);
    this.name = 'LanzouError';
    this.kind = kind;
  }
}

export class LanzouAuthError extends LanzouError {
  constructor(message = '蓝奏云登录已失效，请重新连接。') {
    super(message, 'auth');
    this.name = 'LanzouAuthError';
  }
}

export type LanzouFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface LanzouClientOptions {
  baseUrl?: string;
  apiFileBaseUrl?: string;
  cookies?: LanzouCookie[];
  fetchImpl?: LanzouFetch;
  userAgent?: string;
  timeoutMs?: number;
  /** Opens a Lanzou share/download page in a real browser session to solve its JS challenge and returns the cookies. */
  solvePage?: (url: string) => Promise<LanzouCookie[]>;
}

export const DEFAULT_LANZOU_BASE_URL = 'https://pc.woozooo.com';
export const DEFAULT_LANZOU_APIFILE_BASE_URL = 'https://apifile2.woozooo.com';
const LANZOU_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 30_000;

export function normalizeLanzouBaseUrl(raw?: string): string {
  const value = (raw ?? process.env.CODEXVAULT_LANZOU_BASE_URL ?? DEFAULT_LANZOU_BASE_URL).trim() || DEFAULT_LANZOU_BASE_URL;
  return value.replace(/\/+$/, '');
}

/** The download API lives on apifile2.woozooo.com in production; mock/custom bases serve it from the same origin. */
export function normalizeApiFileBaseUrl(raw: string | undefined, baseUrl: string): string {
  const value = (raw ?? process.env.CODEXVAULT_LANZOU_APIFILE_BASE_URL ?? '').trim();
  if (value) return value.replace(/\/+$/, '');
  return baseUrl === DEFAULT_LANZOU_BASE_URL ? DEFAULT_LANZOU_APIFILE_BASE_URL : baseUrl;
}

export function mergeLanzouCookies(...lists: LanzouCookie[][]): LanzouCookie[] {
  const map = new Map<string, LanzouCookie>();
  for (const list of lists) {
    for (const cookie of list) {
      if (!cookie || !cookie.name) continue;
      map.set(cookie.name + '@' + (cookie.domain ?? ''), { ...cookie });
    }
  }
  return [...map.values()];
}

export function lanzouCookieHeader(cookies: LanzouCookie[]): string {
  const map = new Map<string, string>();
  for (const cookie of cookies) {
    if (cookie && cookie.name) map.set(cookie.name, cookie.value);
  }
  return [...map.entries()].map(([name, value]) => name + '=' + value).join('; ');
}

export function hasLanzouSession(cookies: LanzouCookie[]): boolean {
  const names = new Set(cookies.map((cookie) => cookie.name));
  return names.has('ylogin') && names.has('phpdisk_info');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function extractSign(html: string): string | undefined {
  const patterns = [
    /var\s+isngis\s*=\s*'([^']+)'/,
    /var\s+isngis\s*=\s*"([^"]+)"/,
    /'sign'\s*:\s*'([^']+)'/,
    /"sign"\s*:\s*"([^"]+)"/,
    /sign['"]?\s*[:=]\s*['"]?([A-Za-z0-9_=-]{8,})/,
    /[?&]sign=([A-Za-z0-9_=-]+)/
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match && match[1]) return match[1];
  }
  return undefined;
}

function extractKd(html: string): string | undefined {
  const match = html.match(/var\s+kdns\s*=\s*['"]?(\d+)/);
  return match ? match[1] : undefined;
}

function looksLikeChallenge(html: string): boolean {
  return /acw_sc__v2/.test(html) || /var\s+arg1\s*=/.test(html) || (/arg1\s*=/.test(html) && /document\.cookie|location\.href/.test(html));
}

export class LanzouClient {
  private readonly baseUrl: string;
  private readonly apiFileBaseUrl: string;
  private readonly fetchImpl: LanzouFetch;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly solvePage?: (url: string) => Promise<LanzouCookie[]>;
  private cookies: LanzouCookie[];

  constructor(options: LanzouClientOptions = {}) {
    this.baseUrl = normalizeLanzouBaseUrl(options.baseUrl);
    this.apiFileBaseUrl = normalizeApiFileBaseUrl(options.apiFileBaseUrl, this.baseUrl);
    this.cookies = mergeLanzouCookies(options.cookies ?? []);
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.userAgent = options.userAgent ?? LANZOU_UA;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.solvePage = options.solvePage;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getCookies(): LanzouCookie[] {
    return this.cookies.map((cookie) => ({ ...cookie }));
  }

  setCookies(cookies: LanzouCookie[]): void {
    this.cookies = mergeLanzouCookies(this.cookies, cookies);
  }

  getCookieValue(name: string): string | undefined {
    for (let i = this.cookies.length - 1; i >= 0; i -= 1) {
      if (this.cookies[i].name === name) return this.cookies[i].value;
    }
    return undefined;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Referer: this.baseUrl + '/mydisk.php'
    };
    const cookieHeader = lanzouCookieHeader(this.cookies);
    if (cookieHeader) headers.Cookie = cookieHeader;
    return { ...headers, ...extra };
  }

  private async rawFetch(url: string, init: RequestInit, retries = 2, timeoutOverride?: number): Promise<Response> {
    const timeoutMs = timeoutOverride ?? this.timeoutMs;
    let lastError: LanzouError | null = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await this.fetchImpl(url, { ...init, signal: controller.signal });
        if (response.status >= 500 && attempt < retries) {
          await response.text().catch(() => undefined);
          clearTimeout(timer);
          await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
          continue;
        }
        return response;
      } catch {
        lastError = new LanzouError('无法连接蓝奏云，请检查网络后重试。', 'network');
        if (attempt >= retries) throw lastError;
      } finally {
        clearTimeout(timer);
      }
      await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
    }
    throw lastError ?? new LanzouError('无法连接蓝奏云，请检查网络后重试。', 'network');
  }

  private async parseJson(response: Response): Promise<Record<string, unknown>> {
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      if (!response.ok) throw new LanzouError('蓝奏云接口请求失败（HTTP ' + response.status + '）。', 'format');
      throw new LanzouError('蓝奏云返回了无法识别的数据。', 'format');
    }
    if (!isRecord(json)) throw new LanzouError('蓝奏云返回了无法识别的数据。', 'format');
    if (Number(json.zt) === 9 || String(json.info ?? '').toLowerCase().includes('login')) {
      throw new LanzouAuthError();
    }
    return json;
  }

  private apiErrorMessage(json: Record<string, unknown>): string {
    const info = json.info;
    if (typeof info === 'string' && info.trim()) return info.trim().slice(0, 120);
    return '蓝奏云接口返回异常。';
  }

  private async postForm(
    path: string,
    data: Record<string, string>,
    query?: string,
    retries = 2
  ): Promise<Record<string, unknown>> {
    const url = this.baseUrl + path + (query ? '?' + query : '');
    const response = await this.rawFetch(
      url,
      {
        method: 'POST',
        headers: this.headers({
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: this.baseUrl
        }),
        body: new URLSearchParams(data).toString()
      },
      retries
    );
    return this.parseJson(response);
  }

  /** task=47: folders under parentId (root is -1). */
  async listFolders(parentId = '-1'): Promise<LanzouFolder[]> {
    const uid = this.getCookieValue('ylogin') ?? '';
    const json = await this.postForm('/doupload.php', { task: '47', folder_id: parentId }, uid ? 'uid=' + encodeURIComponent(uid) : undefined);
    const text = json.text;
    if (!Array.isArray(text)) {
      if (Number(json.zt) === 1 || Number(json.info) === 1) return [];
      throw new LanzouError(this.apiErrorMessage(json), 'api');
    }
    const folders: LanzouFolder[] = [];
    for (const item of text) {
      if (!isRecord(item)) continue;
      const id = item.fol_id ?? item.folder_id ?? item.id;
      const name = item.name ?? item.folder_name;
      if (id === undefined || id === null || typeof name !== 'string') continue;
      folders.push({ id: String(id), name: name.trim() });
    }
    return folders;
  }

  /** task=2: create a folder and return its id (falls back to re-listing when the id is omitted). */
  async createFolder(parentId: string, name: string, description = ''): Promise<LanzouFolder> {
    const json = await this.postForm(
      '/doupload.php',
      {
        task: '2',
        parent_id: parentId,
        folder_name: name,
        folder_description: description
      },
      undefined,
      0
    );
    const rawId = typeof json.text === 'string' || typeof json.text === 'number' ? String(json.text).trim() : '';
    if (/^[0-9]+$/.test(rawId)) return { id: rawId, name };
    const ok = Number(json.zt) === 1 || Number(json.info) === 1;
    if (!ok) throw new LanzouError(this.apiErrorMessage(json), 'api');
    const folders = await this.listFolders(parentId);
    const found = folders.find((folder) => folder.name === name);
    if (!found) throw new LanzouError('蓝奏云文件夹创建后未能找到。', 'api');
    return found;
  }

  async ensureFolder(name: string, parentId = '-1'): Promise<LanzouFolder> {
    const folders = await this.listFolders(parentId);
    const existing = folders.find((folder) => folder.name === name);
    if (existing) return existing;
    return this.createFolder(parentId, name, 'CodexVault 自动备份');
  }

  /** task=5: lists every file in a folder across pages. */
  async listFiles(folderId: string): Promise<LanzouFile[]> {
    const files = new Map<string, LanzouFile>();
    for (let pg = 1; pg <= 30; pg += 1) {
      const json = await this.postForm('/doupload.php', { task: '5', folder_id: folderId, pg: String(pg) });
      const text = json.text;
      if (!Array.isArray(text) || !text.length) break;
      let added = 0;
      for (const item of text) {
        if (!isRecord(item)) continue;
        const id = item.id ?? item.file_id;
        const name = item.name_all ?? item.name;
        if (id === undefined || id === null || typeof name !== 'string') continue;
        const key = String(id);
        if (files.has(key)) continue;
        const file: LanzouFile = { id: key, name: name.trim() };
        if (typeof item.time === 'string' && item.time) file.time = item.time;
        if (typeof item.size === 'string' && item.size) file.size = item.size;
        files.set(key, file);
        added += 1;
      }
      if (Number(json.info) === 0 || added === 0) break;
    }
    return [...files.values()];
  }

  /** task=1 upload via multipart POST to /html5up.php (current Lanzou web upload endpoint). */
  async uploadFile(folderId: string, fileName: string, data: Buffer, mime = 'application/zip'): Promise<{ id: string; name: string }> {
    const boundary = '----CodexVault' + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
    const parts: Buffer[] = [];
    const field = (name: string, value: string): void => {
      parts.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n', 'utf8'));
    };
    field('task', '1');
    field('vie', '2');
    field('ve', '2');
    field('id', 'WU_FILE_0');
    field('folder_id_bb_n', folderId);
    field('name', fileName);
    parts.push(
      Buffer.from(
        '--' + boundary + '\r\nContent-Disposition: form-data; name="upload_file"; filename="' + fileName + '"\r\nContent-Type: ' + mime + '\r\n\r\n',
        'utf8'
      )
    );
    parts.push(data);
    parts.push(Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8'));
    const body = Buffer.concat(parts);
    const response = await this.rawFetch(this.baseUrl + '/html5up.php', {
      method: 'POST',
      headers: this.headers({
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
        Origin: this.baseUrl,
        Referer: this.baseUrl + '/mydisk.php?item=files&action=index'
      }),
      body: body as unknown as BodyInit
    }, 0, 90_000);
    const json = await this.parseJson(response);
    if (Number(json.zt) !== 1 && Number(json.info) !== 1) throw new LanzouError(this.apiErrorMessage(json), 'api');
    let id = '';
    if (Array.isArray(json.text) && isRecord(json.text[0])) {
      const first = json.text[0];
      id = String(first.id ?? first.file_id ?? '');
    } else if (isRecord(json.text)) {
      id = String(json.text.id ?? json.text.file_id ?? '');
    } else if (typeof json.text === 'string' || typeof json.text === 'number') {
      id = String(json.text);
    }
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      const files = await this.listFiles(folderId);
      const found = files.find((file) => file.name === fileName);
      if (!found) throw new LanzouError('蓝奏云上传后未能确认文件。', 'api');
      id = found.id;
    }
    return { id, name: fileName };
  }

  /** Best-effort profile lookup: UID from cookies, account name from the profile page (/u/<name>). */
  async getProfile(): Promise<{ username?: string; uid?: string }> {
    const result: { username?: string; uid?: string } = {};
    const uid = this.getCookieValue('ylogin');
    if (uid) result.uid = uid;
    try {
      const html = await this.fetchPage(this.baseUrl + '/mydisk.php?item=profile&action=mypower', this.baseUrl + '/mydisk.php');
      const match = html.match(/\/u\/([A-Za-z0-9_%.-]+)/);
      if (match && match[1]) result.username = decodeURIComponent(match[1]);
    } catch {
      // Profile lookup is optional.
    }
    return result;
  }

  /** task=6: delete a file. */
  async deleteFile(fileId: string): Promise<void> {
    const json = await this.postForm('/doupload.php', { task: '6', file_id: fileId }, undefined, 0);
    if (Number(json.zt) !== 1 && Number(json.info) !== 1) throw new LanzouError(this.apiErrorMessage(json), 'api');
  }

  /** task=22: obtains the share URL for a file the account owns. */
  async getShareInfo(fileId: string): Promise<{ shareUrl: string; pwd?: string; name?: string }> {
    const json = await this.postForm('/doupload.php', { task: '22', file_id: fileId });
    const info = isRecord(json.info) ? json.info : isRecord(json.text) ? json.text : undefined;
    if (!info) throw new LanzouError(this.apiErrorMessage(json), 'api');
    const isNewd = typeof info.is_newd === 'string' ? info.is_newd : '';
    const fId = typeof info.f_id === 'string' || typeof info.f_id === 'number' ? String(info.f_id) : '';
    if (!isNewd || !fId) throw new LanzouError('无法获取蓝奏云分享地址。', 'api');
    const result: { shareUrl: string; pwd?: string; name?: string } = {
      shareUrl: isNewd.replace(/\/+$/, '') + '/' + fId
    };
    if (typeof info.pwd === 'string' && info.pwd) result.pwd = info.pwd;
    if (typeof info.name === 'string' && info.name) result.name = info.name;
    return result;
  }

  private async fetchPage(url: string, referer: string): Promise<string> {
    const response = await this.rawFetch(url, {
      method: 'GET',
      headers: this.headers({
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: referer
      })
    });
    if (!response.ok) throw new LanzouError('蓝奏云页面请求失败（HTTP ' + response.status + '）。', 'network');
    return response.text();
  }

  private async fetchPageWithChallenge(url: string, referer: string): Promise<string> {
    let html = await this.fetchPage(url, referer);
    if (!looksLikeChallenge(html)) return html;
    const cookies = this.solvePage ? await this.solvePage(url).catch(() => [] as LanzouCookie[]) : [];
    if (!cookies.length) throw new LanzouError('蓝奏云分享页需要浏览器校验。', 'challenge');
    this.setCookies(cookies);
    html = await this.fetchPage(url, referer);
    if (looksLikeChallenge(html)) throw new LanzouError('蓝奏云分享页需要浏览器校验。', 'challenge');
    return html;
  }

  /**
   * Resolves a direct download link from a share page:
   * share page (isngis/kdns or legacy sign) -> ajaxfile.php (new) or ajaxm.php (legacy) -> jump page (JS challenge) -> file CDN.
   * When fileId is provided the current apifile2.woozooo.com/ajaxfile.php endpoint is used; otherwise the legacy share-origin ajaxm.php.
   */
  async downloadFromShare(shareUrl: string, pwd?: string, fileId?: string): Promise<Buffer> {
    const shareOrigin = new URL(shareUrl).origin;
    let pageUrl = shareUrl;
    let pageHtml = await this.fetchPageWithChallenge(shareUrl, this.baseUrl + '/');
    let sign = extractSign(pageHtml);
    if (!sign) {
      const iframeMatch = pageHtml.match(/<iframe[^>]+src=["']([^"']+)["']/i);
      if (iframeMatch && iframeMatch[1]) {
        pageUrl = new URL(iframeMatch[1], shareUrl).toString();
        pageHtml = await this.fetchPageWithChallenge(pageUrl, shareUrl);
        sign = extractSign(pageHtml);
      }
    }
    if (!sign) throw new LanzouError('无法解析蓝奏云下载签名。', 'format');
    let password = pwd;
    if (!password) {
      const pMatch = pageHtml.match(/[?&"']p=([^&"']+)/) ?? pageUrl.match(/[?&]p=([^&]+)/);
      if (pMatch && pMatch[1]) password = decodeURIComponent(pMatch[1]);
    }
    const form = new URLSearchParams({ action: 'downprocess', sign });
    let ajaxUrl: string;
    if (fileId) {
      ajaxUrl = this.apiFileBaseUrl + '/ajaxfile.php?file=' + encodeURIComponent(fileId);
      form.set('kd', extractKd(pageHtml) ?? '1');
    } else {
      ajaxUrl = shareOrigin + '/ajaxm.php';
      form.set('ves', '1');
    }
    if (password) form.set('p', password);
    const ajaxRes = await this.rawFetch(ajaxUrl, {
      method: 'POST',
      headers: this.headers({
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Origin: shareOrigin,
        Referer: pageUrl,
        Accept: 'application/json, text/plain, */*'
      }),
      body: form.toString()
    });
    const ajaxText = await ajaxRes.text();
    let ajax: unknown;
    try {
      ajax = JSON.parse(ajaxText) as unknown;
    } catch {
      throw new LanzouError('蓝奏云下载接口返回异常。', 'format');
    }
    if (!isRecord(ajax) || Number(ajax.zt) !== 1 || typeof ajax.dom !== 'string' || typeof ajax.url !== 'string') {
      throw new LanzouError('蓝奏云下载接口返回异常。', 'api');
    }
    const jumpUrl = ajax.dom.replace(/\/+$/, '') + '/file/' + ajax.url;
    let jumpRes: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await this.rawFetch(jumpUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: this.headers({
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          Referer: pageUrl
        })
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        jumpRes = res;
        break;
      }
      const body = await res.text();
      if (looksLikeChallenge(body) && attempt === 0 && this.solvePage) {
        const cookies = await this.solvePage(jumpUrl).catch(() => [] as LanzouCookie[]);
        if (cookies.length) {
          this.setCookies(cookies);
          continue;
        }
      }
      throw new LanzouError('蓝奏云下载需要额外验证，请稍后重试。', 'challenge');
    }
    if (!jumpRes) throw new LanzouError('蓝奏云下载需要额外验证，请稍后重试。', 'challenge');
    const location = jumpRes.headers.get('location') as string;
    const directUrl = new URL(location, jumpUrl).toString();
    const fileRes = await this.rawFetch(directUrl, {
      method: 'GET',
      headers: {
        'User-Agent': this.userAgent,
        Accept: '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Referer: jumpUrl
      }
    });
    if (!fileRes.ok) throw new LanzouError('下载蓝奏云文件失败（HTTP ' + fileRes.status + '）。', 'network');
    const buffer = Buffer.from(await fileRes.arrayBuffer());
    if (!buffer.length) throw new LanzouError('蓝奏云返回了空文件。', 'format');
    return buffer;
  }
}
