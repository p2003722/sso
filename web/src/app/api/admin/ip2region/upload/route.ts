import { NextRequest, NextResponse } from 'next/server';

export async function POST(request: NextRequest) {
  // Target Go backend URL
  const url = 'http://localhost:8080/api/admin/ip2region/upload';

  const headers = new Headers();
  
  // Forward all request headers (including Content-Type, Cookie, etc.)
  request.headers.forEach((value, key) => {
    headers.set(key, value);
  });

  try {
    // Forward the request body stream directly
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: request.body,
      // @ts-expect-error Node.js fetch 流式请求体需要 duplex: 'half'
      duplex: 'half',
    });

    if (!res.ok) {
      let errorText = '后端请求失败';
      try {
        const errorJson = await res.json();
        errorText = errorJson.error || errorJson.message || errorText;
      } catch {
        // Not JSON
      }
      return NextResponse.json({ error: errorText }, { status: res.status });
    }

    const data = await res.json();
    return NextResponse.json(data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Next.js upload proxy handler failed:', err);
    return NextResponse.json({ error: '上传代理转发失败: ' + message }, { status: 500 });
  }
}
