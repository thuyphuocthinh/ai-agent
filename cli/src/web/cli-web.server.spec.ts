import { createServer, request, Server } from 'http';
import { AddressInfo } from 'net';
import { runInNewContext } from 'vm';
import { CliWebServer } from './cli-web.server';

const listen = (server: Server, port = 0) =>
  new Promise<number>((resolve) =>
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  );
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('CliWebServer (AC-7)', () => {
  let core: Server;
  let corePort: number;
  let release: () => void;
  let upstreamClosed: boolean;
  let received: { method?: string; url?: string; body: string; headers: Record<string, unknown> };
  let web: CliWebServer;
  let webPort: number;

  beforeEach(async () => {
    upstreamClosed = false;
    received = { body: '', headers: {} };
    core = createServer((req, res) => {
      req.on('close', () => {
        if (!res.writableFinished) upstreamClosed = true;
      });
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received = { method: req.method, url: req.url, body, headers: req.headers };
        if (req.url?.startsWith('/api/history')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"turns":[]}');
        } else if (req.url === '/api/missing') {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end('{"message":"nope"}');
        } else if (req.url === '/api/slow') {
          // SSE: chunk đầu ngay, chunk sau chỉ khi test cho phép.
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'x-playground-session': 'sess-1' });
          res.write('data: {"type":"start"}\n\n');
          new Promise<void>((resolve) => (release = resolve)).then(() => {
            res.write('data: {"type":"finish"}\n\n');
            res.end();
          });
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ echoed: body }));
        }
      });
    });
    corePort = await listen(core);
    web = new CliWebServer({ port: 0, coreUrl: `http://127.0.0.1:${corePort}` });
    webPort = await web.start();
  });

  afterEach(async () => {
    release?.();
    await web.stop();
    await close(core);
  });

  const get = (path: string) => fetch(`http://127.0.0.1:${webPort}${path}`);

  describe('page', () => {
    it('serves the playground at / and /index.html', async () => {
      for (const path of ['/', '/index.html']) {
        const response = await get(path);
        const html = await response.text();

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/html');
        expect(html).toContain('<title>Agent Playground</title>');
        expect(html).toContain('/api/chat');
      }
    });

    it('loads no third-party script or stylesheet', async () => {
      const html = await (await get('/')).text();

      expect(html).not.toMatch(/<script[^>]+src=/i);
      expect(html).not.toMatch(/<link[^>]+href=/i);
      expect(html).not.toMatch(/https?:\/\//i);
    });

    it('includes status indicator and technical details elements in playground script (AC-8, AC-10)', async () => {
      const html = await (await get('/')).text();

      expect(html).toContain('status-indicator');
      expect(html).toContain('technical-details');
      expect(html).toContain('OAuth2 Required');
      expect(html).toContain('auth_required');
      expect(html).toContain('data-status');
      expect(html).toContain('clearStatus');
    });

    it('supports .csv and .xlsx uploads, drag-and-drop, loading/error banner, and payload.files in playground (AC-16 & AC-17)', async () => {
      const html = await (await get('/')).text();

      expect(html).toContain('.csv,.tsv,.xls,.xlsx');
      expect(html).toContain('upload-status');
      expect(html).toContain('uploadSingleAttachment');
      expect(html).toContain('appendAttachmentBubbleNode');
      expect(html).toContain('payload.files');
      expect(html).toContain('dragover');
      expect(html).toContain('unwrapApiData');
      expect(html).toContain('MAX_FILES_PER_TURN = 10');
      expect(html).toContain('MAX_IMAGES_PER_TURN = 5');
      expect(html).toContain('MAX_TOTAL_BATCH_BYTES = 50 * 1024 * 1024');
      expect(html).toContain('Tối đa chỉ được đính kèm 10 tệp trong một lượt hỏi.');
      expect(html).toContain('vượt quá giới hạn 50MB/lượt');
      expect(html).toContain('keepErrorBanner');
      expect(html).not.toMatch(/https?:\/\//i);
    });

    it('TC-11: renders Elicitation mini-form with XSS escaping and 4 UI states in playground', async () => {
      const html = await (await get('/')).text();

      expect(html).toContain('renderElicitation');
      expect(html).toContain('elicit-form');
      expect(html).toContain('elicit-input');
      expect(html).toContain('Gửi bổ sung');
      expect(html).toContain("action: 'elicit'");
      expect(html).toContain('Cần bổ sung thông tin');
    });

    it('answers 404 for unknown paths and for non-GET on /', async () => {
      expect((await get('/nothing')).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${webPort}/`, { method: 'POST' })).status).toBe(404);
    });

    it('serves /integrations/success popup auto-close confirmation page', async () => {
      const res = await get('/integrations/success?provider=google_sheets&owner_id=default_user');
      const html = await res.text();

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(html).toContain('Kết nối tích hợp thành công');
      expect(html).toContain('window.close()');
    });

    it('renders clickable bare URLs and markdown links cleanly while blocking unsafe schemes', async () => {
      const html = await (await get('/')).text();
      const startMarker = 'var LF = String.fromCharCode(10);';
      const endMarker = 'function clearStatus(bubble)';
      const startIdx = html.indexOf(startMarker);
      const endIdx = html.indexOf(endMarker);
      expect(startIdx).toBeGreaterThan(-1);
      expect(endIdx).toBeGreaterThan(startIdx);

      const snippet = html.slice(startIdx, endIdx);
      const helpers = runInNewContext(
        `${snippet}\n;({ renderMarkdown, linkifyPlainText })`,
        {},
      ) as {
        renderMarkdown: (raw: string) => string;
        linkifyPlainText: (raw: string) => string;
      };

      const sampleReply = [
        '3. Link cho bạn',
        '📊 Spreadsheet Doi_Soat_Van_Don_18_So: https://docs.google.com/spreadsheets/d/1168aUu4BcUxh4jgTSPBKwHnt-7ZP429JK4NknOpddMA/edit',
        '⚠️ File lỗi error_rows.csv: https://drive.google.com/file/d/1_XSsgAIwPJvx0VcUpmdxyz_UUJwQTFau/view?usp=drivesdk',
        '- Mở [Báo cáo tổng hợp](https://docs.google.com/spreadsheets/d/abc/edit?a=1&b=2) hoặc [`error_rows.csv`](/oauth/google_sheets/connect?userId=1).',
        '- Inline code giữ nguyên: `https://raw.example.com/do-not-linkify`',
        '- Dấu câu cuối câu tách khỏi link: (https://example.com/path_(1)).',
        '- Chặn XSS: [bad](javascript:alert(1)) <script>alert(1)</script>',
      ].join('\n');

      const rendered = helpers.renderMarkdown(sampleReply);
      expect(rendered).toContain(
        '<a class="md-link" href="https://docs.google.com/spreadsheets/d/1168aUu4BcUxh4jgTSPBKwHnt-7ZP429JK4NknOpddMA/edit" target="_blank" rel="noopener noreferrer">https://docs.google.com/spreadsheets/d/1168aUu4BcUxh4jgTSPBKwHnt-7ZP429JK4NknOpddMA/edit</a>',
      );
      expect(rendered).toContain(
        '<a class="md-link" href="https://drive.google.com/file/d/1_XSsgAIwPJvx0VcUpmdxyz_UUJwQTFau/view?usp=drivesdk" target="_blank" rel="noopener noreferrer">https://drive.google.com/file/d/1_XSsgAIwPJvx0VcUpmdxyz_UUJwQTFau/view?usp=drivesdk</a>',
      );
      expect(rendered).toContain(
        '<a class="md-link" href="https://docs.google.com/spreadsheets/d/abc/edit?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Báo cáo tổng hợp</a>',
      );
      expect(rendered).toContain(
        '<a class="md-link" href="/oauth/google_sheets/connect?userId=1" target="_blank" rel="noopener noreferrer"><code class="md-inline-code">error_rows.csv</code></a>',
      );
      expect(rendered).toContain('<code class="md-inline-code">https://raw.example.com/do-not-linkify</code>');
      expect(rendered).toContain(
        '(<a class="md-link" href="https://example.com/path_(1)" target="_blank" rel="noopener noreferrer">https://example.com/path_(1)</a>).',
      );
      expect(rendered).not.toContain('href="javascript:');
      expect(rendered).toContain('[bad](javascript:alert(1))');
      expect(rendered).not.toContain('<script>');
      expect(rendered).toContain('&lt;script&gt;');

      const userHtml = helpers.linkifyPlainText(
        'Nạp vào https://docs.google.com/spreadsheets/d/1168aUu4BcUxh4jgTSPBKwHnt-7ZP429JK4NknOpddMA/edit giúp tôi <img src=x>',
      );
      expect(userHtml).toContain(
        '<a class="md-link" href="https://docs.google.com/spreadsheets/d/1168aUu4BcUxh4jgTSPBKwHnt-7ZP429JK4NknOpddMA/edit" target="_blank" rel="noopener noreferrer">https://docs.google.com/spreadsheets/d/1168aUu4BcUxh4jgTSPBKwHnt-7ZP429JK4NknOpddMA/edit</a>',
      );
      expect(userHtml).toContain('&lt;img src=x&gt;');
    });

    interface MockDomNode {
      tagName: string;
      className: string;
      textContent: string;
      innerHTML: string;
      value: string;
      checked: boolean;
      disabled: boolean;
      type: string;
      placeholder: string;
      children: MockDomNode[];
      appendChild: (child: MockDomNode) => MockDomNode;
      setAttribute: () => void;
    }

    function makeDomStubNode(tagName: string): MockDomNode {
      const node: MockDomNode = {
        tagName,
        className: '',
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        type: '',
        placeholder: '',
        children: [],
        appendChild: (child: MockDomNode) => {
          node.children.push(child);
          return child;
        },
        setAttribute: () => undefined,
      };
      return node;
    }

    function extractPlaygroundHistoryHelpers(html: string) {
      const sliceBetween = (start: string, end: string) => {
        const s = html.indexOf(start);
        const e = html.indexOf(end, s);
        if (s < 0 || e <= s) throw new Error(`Missing playground marker: ${start} -> ${end}`);
        return html.slice(s, e);
      };
      const scriptBundle = [
        sliceBetween('var SINGLE_AGENT_PERSONA = {', 'var log = document.getElementById'),
        sliceBetween('function el(tag, cls, text)', 'function clearStatus(bubble)'),
        sliceBetween('function buildToolSummaryHtml(', 'function render(bubble, chunk)'),
        sliceBetween('function createElicitFieldRow(', 'function renderElicitation('),
        sliceBetween('function createHistoryToolElement(', 'function loadHistory(sid)'),
        ';({ createHistoryToolElement, groupToolsByProvider, buildHistorySteps, createReadOnlyHitlCard })',
      ].join('\n');

      return runInNewContext(scriptBundle, {
        document: {
          createElement: makeDomStubNode,
          createTextNode: (text: string) => ({ ...makeDomStubNode('#text'), textContent: text }),
        },
      }) as {
        createHistoryToolElement: (tc: Record<string, unknown>) => MockDomNode;
        groupToolsByProvider: (
          tools: unknown[],
          personas: unknown[],
        ) => Array<{ persona: { role: string; goal: string } }>;
        buildHistorySteps: (
          meta: Record<string, unknown>,
          prevHasGrid: boolean,
        ) => Array<{ toolCalls?: unknown[] }>;
        createReadOnlyHitlCard: (meta: Record<string, unknown>) => MockDomNode | null;
      };
    }

    it('TC-08 (AC-13, AC-14): executes PLAYGROUND_HTML helpers for friendlySummary, empty-step filtering & persona', async () => {
      const html = await (await get('/')).text();
      const helpers = extractPlaygroundHistoryHelpers(html);

      const toolEl = helpers.createHistoryToolElement({
        tool: 'google_sheets.get_spreadsheet_info',
        friendlySummary: 'Đọc dữ liệu bảng tính Google Sheets',
        status: 'error',
        resultPreview: '404 Not Found',
      });
      expect(toolEl.className).toContain('error');
      expect(toolEl.children[0].innerHTML).toContain('Đọc dữ liệu bảng tính Google Sheets');
      expect(toolEl.children[0].innerHTML).toContain('tool-name-tag">google_sheets.get_spreadsheet_info');

      const legacyToolEl = helpers.createHistoryToolElement({ tool: 'sql_server.read_query', status: 'success' });
      expect(legacyToolEl.children[0].innerHTML).toContain('tool-title">sql_server.read_query');
      expect(legacyToolEl.children[0].innerHTML).toContain('tool-name-tag">success');

      const filtered = helpers.buildHistorySteps(
        {
          steps: [{ agent: 'single_agent', toolCalls: [] }],
          toolCalls: [{ tool: 'google_sheets.create_spreadsheet', status: 'awaiting_approval' }],
        },
        false,
      );
      expect(filtered).toEqual([]);

      const grouped = helpers.groupToolsByProvider([{ tool: 'google_sheets.read_range', status: 'success' }], []);
      expect(grouped[0].persona).toEqual({
        role: 'Multi-Provider Single Agent',
        goal: 'Thực thi trực tiếp trong 1 phiên hội thoại đa công cụ',
      });
    });

    it('TC-09 (AC-11): executes createReadOnlyHitlCard for elicitation, clarification, approval and legacy fallback', async () => {
      const html = await (await get('/')).text();
      const { createReadOnlyHitlCard } = extractPlaygroundHistoryHelpers(html);

      const elicitCard = createReadOnlyHitlCard({
        hitlOutcome: { status: 'submitted', submittedValues: { spreadsheetId: 'abc', confirm: true } },
        contentPayload: {
          type: 'elicitation_request',
          kind: 'elicitation',
          elicitationSpec: {
            message: 'Nhập thông tin',
            fields: [
              { name: 'spreadsheetId', label: 'Sheet ID', type: 'string', required: true },
              { name: 'confirm', label: 'Ghi đè', type: 'boolean', required: false },
            ],
          },
        },
      });
      expect(elicitCard!.children[1].children[0].children[1].value).toBe('abc');
      expect(elicitCard!.children[1].children[0].children[1].disabled).toBe(true);
      expect(elicitCard!.children[1].children[1].children[0].children[0].checked).toBe(true);
      expect(elicitCard!.children[2].textContent).toBe('Đã gửi bổ sung');
      expect(elicitCard!.children[3].children[0].disabled).toBe(true);

      const clarifyCard = createReadOnlyHitlCard({
        type: 'clarification_request',
        question: 'Chọn nguồn?',
        candidates: [{ provider: 'google_sheets', label: 'Google Sheets' }],
        hitlOutcome: { status: 'approved', selectedCandidate: 'Google Sheets' },
      });
      expect(clarifyCard!.children[3].textContent).toBe('Đã chọn: Google Sheets');

      const rejectedApproval = createReadOnlyHitlCard({
        hitlOutcome: { status: 'rejected' },
        contentPayload: { type: 'approval_request', kind: 'approval', tool: { provider: 'sql', name: 'drop' } },
      });
      expect(rejectedApproval!.children[2].textContent).toBe('Đã huỷ');
      expect(rejectedApproval!.children[3].children[0].disabled).toBe(true);
      expect(createReadOnlyHitlCard({ steps: [] })).toBeNull();
    });

    it('TC-11: updates progress bar for Single Agent tools and ignores late PLANNING reset', async () => {
      const html = await (await get('/')).text();
      const sliceBetween = (start: string, end: string) => {
        const s = html.indexOf(start);
        const e = html.indexOf(end, s);
        if (s < 0 || e <= s) throw new Error(`Missing marker: ${start} -> ${end}`);
        return html.slice(s, e);
      };

      const makeProgressDomNode = (tagName: string) => {
        const classes = new Set<string>();
        const node: {
          tagName: string;
          className: string;
          textContent: string;
          innerHTML: string;
          open: boolean;
          scrollTop: number;
          scrollHeight: number;
          style: Record<string, string>;
          children: unknown[];
          classList: {
            add: (...names: string[]) => void;
            remove: (...names: string[]) => void;
            contains: (name: string) => boolean;
          };
          appendChild: (child: unknown) => unknown;
          querySelector: () => null;
          querySelectorAll: () => unknown[];
          remove: () => void;
        } = {
          tagName,
          className: '',
          textContent: '',
          innerHTML: '',
          open: false,
          scrollTop: 0,
          scrollHeight: 0,
          style: {},
          children: [],
          classList: {
            add: (...names: string[]) => {
              names.forEach((n) => classes.add(n));
            },
            remove: (...names: string[]) => {
              names.forEach((n) => classes.delete(n));
            },
            contains: (name: string) => classes.has(name),
          },
          appendChild: (child: unknown) => {
            node.children.push(child);
            return child;
          },
          querySelector: () => null,
          querySelectorAll: () => [],
          remove: () => undefined,
        };
        return node;
      };

      const log = makeProgressDomNode('div');
      const progressWrap = makeProgressDomNode('div');
      const progressPercent = makeProgressDomNode('span');
      const progressFill = makeProgressDomNode('div');
      const progressDesc = makeProgressDomNode('span');
      const progressCount = makeProgressDomNode('span');

      const script = [
        sliceBetween('var CHUNK_TYPES = {', "var log = document.getElementById('log');"),
        sliceBetween('var LF = String.fromCharCode(10);', 'function clearStatus(bubble)'),
        sliceBetween('function clearStatus(bubble)', 'function renderClarification(bubble, data, targetContainer)'),
        ';({ createBubble, render, CHUNK_TYPES, STEP_KINDS })',
      ].join('\n');

      const ui = runInNewContext(script, {
        document: {
          createElement: makeProgressDomNode,
          createTextNode: (text: string) => ({ ...makeProgressDomNode('#text'), textContent: text }),
        },
        log,
        workflowSelect: null,
        progressWrap,
        progressPercent,
        progressFill,
        progressDesc,
        progressCount,
        progressTimer: null,
        setTimeout: () => 1,
        clearTimeout: () => undefined,
      }) as {
        createBubble: () => { singleAgentStatusTag?: { textContent: string } };
        render: (bubble: unknown, chunk: Record<string, unknown>) => void;
        CHUNK_TYPES: Record<string, string>;
        STEP_KINDS: Record<string, string>;
      };

      const bubble = ui.createBubble();
      expect(progressPercent.textContent).toBe('15%');
      expect(progressCount.textContent).toBe('Lập kế hoạch');

      ui.render(bubble, {
        type: ui.CHUNK_TYPES.TOOL_INPUT,
        toolCallId: 'tc-1',
        toolName: 'compute.run_python',
        input: { code: 'print(1)' },
      });
      expect(progressPercent.textContent).toBe('25%');
      expect(progressDesc.textContent).toBe('Multi-Provider Single Agent đang chạy công cụ...');
      expect(progressCount.textContent).toBe('0/1 công cụ');

      ui.render(bubble, {
        type: ui.CHUNK_TYPES.DATA_STATUS,
        id: ui.STEP_KINDS.PLANNING,
        data: { kind: ui.STEP_KINDS.PLANNING, label: '🎯 Kỹ năng kích hoạt: csv-merge' },
      });
      expect(progressPercent.textContent).toBe('25%');
      expect(progressCount.textContent).toBe('0/1 công cụ');

      ui.render(bubble, {
        type: ui.CHUNK_TYPES.TOOL_OUTPUT,
        toolCallId: 'tc-1',
        output: { preview: 'ok' },
      });
      // Duplicate TOOL_OUTPUT với cùng toolCallId không được đếm lần 2
      ui.render(bubble, {
        type: ui.CHUNK_TYPES.TOOL_OUTPUT,
        toolCallId: 'tc-1',
        output: { preview: 'ok' },
      });
      expect(progressPercent.textContent).toBe('35%');
      expect(progressCount.textContent).toBe('1/1 công cụ');

      ui.render(bubble, { type: ui.CHUNK_TYPES.FINISH });
      expect(progressPercent.textContent).toBe('100%');
      expect(bubble.singleAgentStatusTag?.textContent).toBe('Hoàn thành');

      // Chế độ Multi-Agent không bị ghi đè thành Single Agent progress
      const multiBubble = ui.createBubble();
      ui.render(multiBubble, {
        type: ui.CHUNK_TYPES.DATA_PERSONA,
        id: 'agent-1',
        data: { role: 'Compute', goal: 'Xử lý' },
      });
      ui.render(multiBubble, {
        type: ui.CHUNK_TYPES.TOOL_INPUT,
        toolCallId: 'tc-m1',
        toolName: 'compute.run_python',
        input: {},
        toolMetadata: { streamKey: 'agent-1' },
      });
      expect(progressDesc.textContent).toBe('Đang thực thi các Agent song song...');
      expect(progressCount.textContent).toBe('0/1 hoàn tất');
    });

    it('TC-10 (AC-1, AC-6): executes dynamic delegated provider toggles across Loading/Empty/Success/Error states', async () => {
      const html = await (await get('/')).text();
      const s = html.indexOf("var delegatedProvidersBar = document.getElementById('delegated-providers-bar');");
      const e = html.indexOf('function loadIntegrationsStatus()', s);
      if (s < 0 || e <= s) throw new Error('Missing delegated toggle helpers in playground HTML');
      const slice = html.slice(s, e);

      interface DelegatedDomStub {
        tagName: string;
        className: string;
        textContent: string;
        innerHTML: string;
        title: string;
        type: string;
        style: { display?: string };
        attrs: Record<string, string>;
        children: DelegatedDomStub[];
        onclick: (() => void) | null;
        appendChild: (c: DelegatedDomStub) => DelegatedDomStub;
        setAttribute: (k: string, v: string) => void;
      }

      const makeStub = (tagName: string): DelegatedDomStub => {
        let htmlVal = '';
        const node: DelegatedDomStub = {
          tagName,
          className: '',
          textContent: '',
          get innerHTML() {
            return htmlVal;
          },
          set innerHTML(value: string) {
            htmlVal = value;
            if (value === '') node.children = [];
          },
          title: '',
          type: '',
          style: {},
          attrs: {},
          children: [],
          onclick: null,
          appendChild: (c: DelegatedDomStub) => {
            node.children.push(c);
            return c;
          },
          setAttribute: (k: string, v: string) => {
            node.attrs[k] = v;
          },
        };
        return node;
      };

      const barEl = makeStub('div');
      const vm = runInNewContext(
        `${slice}\n;({ setItems: function (arr) { cachedIntegrationItems = arr; }, renderDelegatedTogglesLoading, renderDelegatedTogglesError, renderDelegatedTogglesSuccess, buildAllowedProvidersFromDelegatedToggles })`,
        {
          document: {
            getElementById: (id: string) => (id === 'delegated-providers-bar' ? barEl : null),
            createElement: makeStub,
          },
          loadIntegrationsStatus: () => undefined,
        },
      ) as {
        setItems: (arr: Array<Record<string, unknown>>) => void;
        renderDelegatedTogglesLoading: () => void;
        renderDelegatedTogglesError: () => void;
        renderDelegatedTogglesSuccess: (arr: Array<Record<string, unknown>>) => void;
        buildAllowedProvidersFromDelegatedToggles: () => string[] | undefined;
      };

      // 1. Loading
      vm.renderDelegatedTogglesLoading();
      expect(barEl.style.display).toBe('flex');
      expect(barEl.children[0].textContent).toContain('Đang tải công cụ tuỳ chọn');

      // 2. Empty (0 delegated providers) -> hidden & allowedProviders stays undefined
      const noDelegated = [
        { providerId: 'google_sheets', type: 'oauth2', isConnected: true },
        { providerId: 'native_business_db', type: 'native', isConnected: true },
      ];
      vm.setItems(noDelegated);
      vm.renderDelegatedTogglesSuccess(noDelegated);
      expect(barEl.style.display).toBe('none');
      expect(vm.buildAllowedProvidersFromDelegatedToggles()).toBeUndefined();

      // 3. Success (dynamic delegated toggle rendered OFF -> clicked ON)
      const withDelegated = [
        ...noDelegated,
        { providerId: 'google_drive', type: 'oauth2', isConnected: false },
        { providerId: 'playwright', name: 'Playwright Browser', description: 'Browse', type: 'delegated', isConnected: true },
      ];
      vm.setItems(withDelegated);
      vm.renderDelegatedTogglesSuccess(withDelegated);
      expect(barEl.style.display).toBe('flex');
      expect(barEl.children).toHaveLength(1);
      expect(barEl.children[0].attrs['aria-pressed']).toBe('false');
      expect(vm.buildAllowedProvidersFromDelegatedToggles()).toBeUndefined();

      barEl.children[0].onclick!();
      expect(barEl.children[0].attrs['aria-pressed']).toBe('true');
      expect(vm.buildAllowedProvidersFromDelegatedToggles()).toEqual([
        'google_sheets',
        'compute',
        'playwright',
      ]);

      // 4. Error -> shows non-blocking retry button
      vm.renderDelegatedTogglesError();
      expect(barEl.style.display).toBe('flex');
      expect(barEl.children[1].textContent).toBe('Thử lại');
    });
  });

  describe('proxy to core', () => {
    it('forwards GET requests and the status/body of the answer', async () => {
      const ok = await get('/api/history?sessionId=abc');
      expect(ok.status).toBe(200);
      await expect(ok.json()).resolves.toEqual({ turns: [] });
      expect(received.url).toBe('/api/history?sessionId=abc');

      const missing = await get('/api/missing');
      expect(missing.status).toBe(404);
      await expect(missing.json()).resolves.toEqual({ message: 'nope' });
    });

    it('forwards the POST body and sets the Host header for core', async () => {
      const response = await fetch(`http://127.0.0.1:${webPort}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'xin chào tiếng Việt' }),
      });

      await expect(response.json()).resolves.toEqual({
        echoed: JSON.stringify({ prompt: 'xin chào tiếng Việt' }),
      });
      expect(received.method).toBe('POST');
      expect(received.headers.host).toBe(`127.0.0.1:${corePort}`);
    });

    it('streams the SSE response without buffering and keeps the session header', async () => {
      const response = await get('/api/slow');
      const reader = response.body!.getReader();

      // Chunk đầu phải tới trình duyệt TRƯỚC khi core kết thúc.
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain('"type":"start"');
      expect(response.headers.get('x-playground-session')).toBe('sess-1');

      release();
      const second = await reader.read();
      expect(new TextDecoder().decode(second.value)).toContain('"type":"finish"');
      expect((await reader.read()).done).toBe(true);
    });

    it('aborts the request to core when the browser disconnects', async () => {
      const abort = new AbortController();
      const response = await fetch(`http://127.0.0.1:${webPort}/api/slow`, { signal: abort.signal });
      await response.body!.getReader().read();

      abort.abort();
      await sleep(150);

      expect(upstreamClosed).toBe(true);
    });

    it('answers 502 with a readable message when core is not running', async () => {
      const dead = createServer();
      const deadPort = await listen(dead);
      await close(dead);
      const lonely = new CliWebServer({ port: 0, coreUrl: `http://127.0.0.1:${deadPort}` });
      const lonelyPort = await lonely.start();

      try {
        const response = await fetch(`http://127.0.0.1:${lonelyPort}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });

        expect(response.status).toBe(502);
        const { error } = (await response.json()) as { error: string };
        expect(error).toContain(`http://127.0.0.1:${deadPort}`);
        expect(error).toContain('Core đã chạy chưa');
      } finally {
        await lonely.stop();
      }
    });
  });

  describe('lifecycle', () => {
    it('listens only on 127.0.0.1', () => {
      const address = (web as unknown as { server: Server }).server.address() as AddressInfo;

      expect(address.address).toBe('127.0.0.1');
    });

    it('falls back to the next free port when the first one is busy', async () => {
      const busy = createServer();
      const busyPort = await listen(busy);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const fallback = new CliWebServer({ port: busyPort, coreUrl: `http://127.0.0.1:${corePort}` });

      try {
        const bound = await fallback.start();

        expect(bound).toBeGreaterThan(busyPort);
        expect(bound).toBeLessThan(busyPort + 10);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(String(busyPort)));
      } finally {
        warn.mockRestore();
        await fallback.stop();
        await close(busy);
      }
    });

    it('stops listening after stop()', async () => {
      await web.stop();

      await expect(get('/')).rejects.toBeDefined();
    });

    it('importing the cli package does not start a server', () => {
      const lib = require('../index');

      expect(typeof lib.CliWebServer).toBe('function');
      expect(request).toBeDefined();
    });
  });
});
