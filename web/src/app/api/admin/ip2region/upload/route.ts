import { NextRequest, NextResponse } from 'next/server';

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'proxy-authorization',
  'proxy-authenticate',
  'content-length',
]);

export async function POST(request: NextRequest) {
  const backendOrigin = (process.env.SSO_BACKEND_ORIGIN || 'http://127.0.0.1:8080').replace(/\/+$/, '');
  const url = `${backendOrigin}/api/admin/ip2region/upload`;

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });

  // 透传客户端来源信息供后端审计与限流使用
  const forwardedHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (forwardedHost && !headers.has('x-forwarded-host')) {
    headers.set('x-forwarded-host', forwardedHost);
  }
  const forwardedProto = request.nextUrl.protocol.replace(':', '');
  if (forwardedProto && !headers.has('x-forwarded-proto')) {
    headers.set('x-forwarded-proto', forwardedProto);
  }
  const clientIp =
    request.headers.get('x-forwarded-for') ||
    request.headers.get('x-real-ip') ||
    '';
  if (clientIp && !headers.has('x-forwarded-for')) {
    headers.set('x-forwarded-for', clientIp);
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: request.body,
      // @ts-expect-error Node.js fetch 流式请求体需要 duplex: 'half'
      duplex: 'half',
    });

    const rawText = await res.text();
    let parsed: Record<string, unknown> | null = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const errorText =
        (parsed && typeof parsed.error === 'string' && parsed.error) ||
        (parsed && typeof parsed.message === 'string' && parsed.message) ||
        rawText.slice(0, 200) ||
        '后端请求失败';
      return NextResponse.json({ error: errorText }, { status: res.status });
    }

    if (parsed !== null) {
      return NextResponse.json(parsed, { status: res.status });
    }
    return NextResponse.json({ message: rawText || '上传成功' }, { status: res.status });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Next.js upload proxy handler failed:', err);
    return NextResponse.json({ error: '上传代理转发失败: ' + message }, { status: 500 });
  }
}
