// Stripe REST API はネスト構造を bracket 記法の form-encoded で受け取る
// 例: line_items[0][price_data][unit_amount]=1500
// SDK を使わず fetch 直叩きにする理由：Workers 無料枠でのバンドル最小化 + 依存ゼロ方針

export function stripeFormEncode(obj, prefix = '', out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        if (v !== null && typeof v === 'object') stripeFormEncode(v, `${name}[${i}]`, out);
        else out.append(`${name}[${i}]`, String(v));
      });
    } else if (typeof value === 'object') {
      stripeFormEncode(value, name, out);
    } else {
      out.append(name, String(value));
    }
  }
  return out;
}

export async function stripeCreateCheckoutSession({ params, secretKey, stripeAccount, fetchImpl = fetch }) {
  const headers = {
    Authorization: `Bearer ${secretKey}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  // Stripe Connect direct charge：接続アカウント上で決済を作成（hosted 版）
  if (stripeAccount) headers['Stripe-Account'] = stripeAccount;
  const res = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers,
    body: stripeFormEncode(params).toString(),
  });
  const body = await res.json();
  if (!res.ok) {
    return { ok: false, status: res.status, error: body?.error?.message ?? 'stripe_error' };
  }
  return { ok: true, session: body };
}
