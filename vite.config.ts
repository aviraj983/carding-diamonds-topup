import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, Plugin} from 'vite';

function freeFireApiPlugin(): Plugin {
  return {
    name: 'free-fire-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        // Payment callback / webhook route
        if (req.url && req.url.startsWith('/api/payment/callback') && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', async () => {
            console.log('Payment webhook received:', body);
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = 200;
            res.end(JSON.stringify({ success: true, status: 'OK' }));
          });
          return;
        }

        // Payment create-order API route
        if (req.url && req.url.startsWith('/api/payment/create-order') && req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', async () => {
            try {
              const data = JSON.parse(body || '{}');
              const { amount, playerUid, diamonds, country, currency, paymentMethod } = data;
              const crypto = await import('crypto');

              const isBangladesh = country === 'BD' || currency === 'BDT' || paymentMethod === 'bkash' || paymentMethod === 'nagad' || paymentMethod === 'bank';
              const isPakistan = country === 'PK' || currency === 'PKR' || paymentMethod === 'easypaisa' || paymentMethod === 'jazzcash';

              const host = req.headers.host || 'localhost:3000';
              const isHttps = !host.includes('localhost') && (req.headers['x-forwarded-proto'] === 'https' || (req.socket as any)?.encrypted);
              const appBaseUrl = isHttps ? `https://${host}` : (process.env.APP_URL || 'https://carding-diamonds-topup.vercel.app');
              const callbackUrl = `${appBaseUrl}/api/payment/callback`;

              // ============================================
              // Pakistan Gateway: EDPay (Easypaisa / JazzCash)
              // ============================================
              if (isPakistan) {
                const edPayBaseUrl = process.env.EDPAY_BASE_URL || 'https://ed-pay.space';
                const edPayKeyId = process.env.EDPAY_KEY_ID || 'pk_in_96a38eb305e2f97e';
                const edPaySecret = process.env.EDPAY_SECRET || 'sk_045cd192007c299d1e9f00e34cc4cc3323b70face12a41b4';
                const formattedAmount = String(Math.round(amount || 0));
                const merOrderNo = `FFPK_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;
                const returnUrl = `${appBaseUrl}/?status=success&orderId=${merOrderNo}`;

                let cleanMobile = (data.mobile || '').replace(/[^\d]/g, '');
                if (cleanMobile.length === 10 && cleanMobile.startsWith('3')) {
                  cleanMobile = '0' + cleanMobile;
                }
                if (!cleanMobile || cleanMobile.length !== 11 || !cleanMobile.startsWith('03')) {
                  cleanMobile = '03001234567';
                }

                // Pakistan Gateway: EasyPaisa (PK_WALLET_EASYPAISA) or JazzCash (PK_WALLET_JAZZCASH)
                const isJazzCash = paymentMethod === 'jazzcash' || paymentMethod === 'PK_WALLET_JAZZCASH' || paymentMethod === 'EDJC';
                const payMethod = isJazzCash ? 'PK_WALLET_JAZZCASH' : 'PK_WALLET_EASYPAISA';

                const edPayPayload: Record<string, string> = {
                  merOrderNo: merOrderNo,
                  amount: formattedAmount,
                  payMethod: payMethod,
                  mobile: cleanMobile,
                  returnUrl: returnUrl,
                  notifyUrl: callbackUrl,
                };

                if (playerUid) {
                  edPayPayload.accountName = `FF_${playerUid}`;
                }
                if (data.cnic) {
                  edPayPayload.cnic = String(data.cnic).replace(/[^\d]/g, '');
                } else if (isJazzCash) {
                  edPayPayload.cnic = '3520112345671';
                }

                console.log('Sending EDPay PK Pay-in request (base):', JSON.stringify(edPayPayload, null, 2));

                let responseData: any = null;
                let paymentUrl: string | null = null;
                let lastError = '';

                // Retry up to 3 times with 2s delay (EDPay upstream can be intermittent)
                for (let attempt = 1; attempt <= 3; attempt++) {
                  // Generate a fresh merOrderNo for each attempt to avoid duplicate rejections
                  const attemptOrderNo = `FFPK_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;
                  edPayPayload.merOrderNo = attemptOrderNo;

                  try {
                    console.log(`EDPay attempt ${attempt}/3 (orderNo: ${attemptOrderNo})...`);
                    const resp = await fetch(`${edPayBaseUrl}/api/public/payment/order/create`, {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                        'X-EDPay-Key-Id': edPayKeyId,
                        'X-EDPay-Secret': edPaySecret,
                      },
                      body: JSON.stringify(edPayPayload),
                    });

                    const rawText = await resp.text();
                    console.log(`EDPay attempt ${attempt} response:`, resp.status, rawText.substring(0, 300));

                    if (resp.status === 502 || rawText.includes('error code: 502')) {
                      lastError = 'upstream_502';
                      if (attempt < 3) {
                        await new Promise(r => setTimeout(r, 2000));
                        continue;
                      }
                      break;
                    }

                    try {
                      responseData = JSON.parse(rawText);
                    } catch (e) {}

                    if (responseData && responseData.code === 0 && responseData.data?.paymentLink) {
                      paymentUrl = responseData.data.paymentLink;
                    } else {
                      lastError = responseData?.msg || 'Unknown gateway error';
                    }
                    break;
                  } catch (e: any) {
                    console.error(`EDPay attempt ${attempt} exception:`, e?.message || e);
                    lastError = 'network';
                    if (attempt < 3) {
                      await new Promise(r => setTimeout(r, 2000));
                    }
                  }
                }

                res.setHeader('Content-Type', 'application/json');
                if (paymentUrl) {
                  res.statusCode = 200;
                  res.end(JSON.stringify({
                    success: true,
                    paymentUrl: paymentUrl,
                    checkoutUrl: paymentUrl,
                    orderId: responseData?.data?.merOrderNo || merOrderNo,
                    orderNo: responseData?.data?.orderNo,
                    amount: responseData?.data?.amount || formattedAmount,
                  }));
                } else {
                  res.statusCode = 200;
                  const errorMsg = lastError === 'upstream_502'
                    ? 'EDPay upstream payment provider is temporarily down (502). This is an issue on EDPay/Rinvexpay side — please try again in a few minutes or contact your EDPay account manager.'
                    : lastError === 'network'
                    ? 'Network error connecting to Pakistan payment gateway. Please check your internet and try again.'
                    : lastError || 'Failed to initialize Pakistan payment gateway. Please try again.';
                  res.end(JSON.stringify({ success: false, error: errorMsg }));
                }
                return;
              }

              // ============================================
              // Bangladesh Gateway: BD Pay / Sunpay (bKash / Nagad)
              // ============================================
              if (isBangladesh) {
                const bdApiKey = process.env.BDPAY_API_KEY || process.env.SUNPAY_API_KEY || 'eb0659540352f2e722ee47f04a578eabd092f8918db57e59b7f9037e0d0972db';
                const bdApiSecret = process.env.BDPAY_API_SECRET || process.env.SUNPAY_API_SECRET || '88cd4af04ebdc69d92467c81090fa2f8ee3a6f3c4bd97327b7c01706dec586a2';
                const bdMerchantId = process.env.BDPAY_MERCHANT_ID || process.env.SUNPAY_MERCHANT_ID || '96094632';
                const bdBaseUrl = process.env.BDPAY_BASE_URL || 'https://bd.ttpay.buzz/api/public/v1';

                const orderId = `ORDER_BDT_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
                const returnUrl = `${appBaseUrl}/?status=success&orderId=${orderId}`;

                let cleanMobile = (data.mobile || data.customer_phone || '').replace(/[^\d]/g, '');
                if (cleanMobile.length === 10 && cleanMobile.startsWith('1')) {
                  cleanMobile = '0' + cleanMobile;
                }
                if (!cleanMobile || cleanMobile.length !== 11 || !cleanMobile.startsWith('01')) {
                  cleanMobile = '01711223344';
                }

                const bdPayBody = {
                  order_id: orderId,
                  amount: Math.round(Number(amount || 0)),
                  currency: 'BDT',
                  method: paymentMethod === 'nagad' ? 'nagad' : 'bkash',
                  customer_name: playerUid ? `FF_${playerUid}` : (data.customer_name || 'FreeFire Player'),
                  customer_phone: cleanMobile,
                  customer_email: data.customer_email || (playerUid ? `player_${playerUid}@topup.com` : 'customer@topup.com'),
                  notify_url: callbackUrl,
                  return_url: returnUrl,
                };

                const rawJsonBody = JSON.stringify(bdPayBody);
                const signature = crypto.createHmac('sha256', bdApiSecret).update(rawJsonBody, 'utf8').digest('hex');

                console.log('Sending BD Pay (Sunpay) Pay-in request:', rawJsonBody);

                let resData: any = null;
                let paymentUrl: string | null = null;

                try {
                  const resp = await fetch(`${bdBaseUrl}/payins`, {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Api-Key': bdApiKey,
                      'X-Signature': signature,
                    },
                    body: rawJsonBody,
                  });

                  const resText = await resp.text();
                  console.log('BD Pay raw response:', resp.status, resText);
                  try { resData = JSON.parse(resText); } catch(e) {}

                  if (resData && (resData.status === 'success' || resData.code === 200)) {
                    paymentUrl = resData.data?.payment_url || resData.data?.checkout_url || resData.payment_url;
                  }
                } catch (e: any) {
                  console.error('BD Pay API fetch exception:', e?.message || e);
                }

                res.setHeader('Content-Type', 'application/json');
                if (paymentUrl) {
                  res.statusCode = 200;
                  res.end(JSON.stringify({
                    success: true,
                    paymentUrl: paymentUrl,
                    checkoutUrl: paymentUrl,
                    orderId: resData?.data?.order_id || orderId,
                    orderNo: resData?.data?.transaction_id,
                    amount: resData?.data?.amount || String(bdPayBody.amount),
                  }));
                } else {
                  const errorMsg =
                    resData?.errors?.currency?.[0] ||
                    resData?.message ||
                    resData?.msg ||
                    'BD Pay (Sunpay) payment gateway error. Please try again.';
                  res.statusCode = 200;
                  res.end(JSON.stringify({
                    success: false,
                    error: errorMsg,
                  }));
                }
                return;
              }

              // ============================================
              // India Gateway: WatchPays (UPI)
              // ============================================
              const merchantId = process.env.WATCHPAYS_MERCHANT_ID || '100666060';
              const apiKey = process.env.WATCHPAYS_API_KEY || 'c76ec04f7b270339aaa05d66c71aed94';
              const formattedAmount = Number(amount || 0).toFixed(2);
              const merchantOrderNo = `ORD${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
              const extraData = playerUid ? `UID_${playerUid}` : `Diamonds_${diamonds || ''}`;

              const signParams: Record<string, string> = {
                amount: formattedAmount,
                callback_url: callbackUrl,
                merchant_id: merchantId,
                merchant_order_no: merchantOrderNo,
              };

              let signStr = '';
              for (const k of Object.keys(signParams).sort()) {
                signStr += `${k}=${signParams[k]}&`;
              }
              signStr += `key=${apiKey}`;
              const signature = crypto.createHash('md5').update(signStr).digest('hex');

              const requestPayload = {
                merchant_id: merchantId,
                api_key: apiKey,
                amount: formattedAmount,
                merchant_order_no: merchantOrderNo,
                callback_url: callbackUrl,
                extra: extraData,
                signature: signature,
              };

              console.log('Sending WatchPays API request:', JSON.stringify(requestPayload, null, 2));

              let resData: any = null;
              let paymentUrl: string | null = null;

              try {
                const resp = await fetch('https://api.watchpays.com/v1/create', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(requestPayload),
                });

                const resText = await resp.text();
                console.log('WatchPays raw response:', resText);
                try { resData = JSON.parse(resText); } catch(e) {}

                if (resData && resData.success && resData.payment_url) {
                  paymentUrl = resData.payment_url;
                }
              } catch (e: any) {
                console.error('WatchPays API fetch exception:', e?.message || e);
              }

              res.setHeader('Content-Type', 'application/json');
              if (paymentUrl) {
                res.statusCode = 200;
                res.end(JSON.stringify({
                  success: true,
                  paymentUrl: paymentUrl,
                  checkoutUrl: paymentUrl,
                  merchantOrderNo: resData?.merchant_order_no || merchantOrderNo,
                  amount: resData?.amount || formattedAmount,
                }));
              } else {
                res.statusCode = 200;
                res.end(JSON.stringify({
                  success: false,
                  error: resData?.message || 'Payment gateway error. Please try again.',
                }));
              }
            } catch (err: any) {
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
            }
          });
          return;
        }

        if (req.url && req.url.startsWith('/api/verify-uid')) {
          try {
            const parsedUrl = new URL(req.url, 'http://localhost');
            const uid = (parsedUrl.searchParams.get('uid') || '').trim();

            if (!uid || !/^\d{5,14}$/.test(uid)) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: true, status: 400, msg: 'Invalid Free Fire UID' }));
              return;
            }

            const apiKey = process.env.NEFERBYTE_API_KEY || '7e7fd9cae78a542bf3ba679f94a5afa2';
            const targetUrl = `https://api.neferbyte.com/game-id-checker/ff-global/${encodeURIComponent(uid)}`;

            const apiResponse = await fetch(targetUrl, {
              method: 'GET',
              headers: {
                'x-api-key': apiKey,
                'Accept': 'application/json',
              },
            });

            const data = await apiResponse.json().catch(() => null);

            res.setHeader('Content-Type', 'application/json');
            if (!apiResponse.ok || !data || data.error === true || !data.data?.username) {
              res.statusCode = 200;
              res.end(JSON.stringify({ error: true, status: 404, msg: 'Player UID not found', data: null }));
              return;
            }

            res.statusCode = 200;
            res.end(JSON.stringify(data));
          } catch (err: any) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: true, status: 500, msg: err?.message || 'Server error' }));
          }
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), freeFireApiPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
