import crypto from "crypto";

function generateWatchPaysSignature(params, apiKey) {
  const filtered = {};
  for (const key of Object.keys(params)) {
    if (params[key] !== undefined && params[key] !== null && params[key] !== "") {
      filtered[key] = String(params[key]);
    }
  }

  const sortedKeys = Object.keys(filtered).sort();
  let signStr = "";
  for (const k of sortedKeys) {
    signStr += `${k}=${filtered[k]}&`;
  }
  signStr += `key=${apiKey}`;

  return crypto.createHash("md5").update(signStr).digest("hex");
}

function generateSunpaySignature(rawJsonBody, secret) {
  return crypto.createHmac("sha256", secret).update(rawJsonBody, "utf8").digest("hex");
}
const generateBDPaySignature = generateSunpaySignature;
const generatePKPaySignature = generateSunpaySignature;

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const { amount, playerUid, diamonds, country, currency, paymentMethod } = body;

    if (!amount) {
      return res.status(400).json({ success: false, error: "Amount is required" });
    }

    const host = req.headers.host || "localhost:3000";
    const isHttps = !host.includes("localhost") && (req.headers["x-forwarded-proto"] === "https" || req.connection?.encrypted);
    const appBaseUrl = isHttps ? `https://${host}` : (process.env.APP_URL || "https://carding-diamonds-topup.vercel.app");
    const callbackUrl = `${appBaseUrl}/api/payment/callback`;

    const isBangladesh = country === "BD" || currency === "BDT" || paymentMethod === "bkash" || paymentMethod === "nagad" || paymentMethod === "bank";
    const isPakistan = country === "PK" || currency === "PKR" || paymentMethod === "easypaisa" || paymentMethod === "jazzcash";

    // ============================================
    // Pakistan Gateway: PK Pay / Sunpay (JazzCash / Easypaisa)
    // ============================================
    if (isPakistan) {
      const pkApiKey = process.env.PKPAY_API_KEY || process.env.SUNPAY_PK_API_KEY || "b4db128e252fde240e155c31643b03b660e99a956bb2e6d14e0fdceee5f7d591";
      const pkApiSecret = process.env.PKPAY_API_SECRET || process.env.SUNPAY_PK_API_SECRET || "3de7a8960a77d1e5bdff2a7399a5515e8a5d9952dff44ae6c09b5756def5c7d1";
      const pkMerchantId = process.env.PKPAY_MERCHANT_ID || process.env.SUNPAY_PK_MERCHANT_ID || "61772995";
      const pkBaseUrl = process.env.PKPAY_BASE_URL || "https://pk.ttpay.buzz/api/public/v1";

      const orderId = `ORDER_PKR_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const returnUrl = `${appBaseUrl}/?status=success&orderId=${orderId}`;

      // Clean mobile format (e.g. 03XXXXXXXXX or default 03001234567)
      let cleanMobile = (body.mobile || body.customer_phone || "").replace(/[^\d]/g, "");
      if (cleanMobile.length === 10 && cleanMobile.startsWith("3")) {
        cleanMobile = "0" + cleanMobile;
      }
      if (!cleanMobile || cleanMobile.length !== 11 || !cleanMobile.startsWith("03")) {
        cleanMobile = "03001234567";
      }

      const isJazzCash = paymentMethod === "jazzcash" || paymentMethod === "jazzcash_transfer" || paymentMethod === "jazzcash_qr" || paymentMethod === "PK_WALLET_JAZZCASH" || paymentMethod === "EDJC";
      const method = isJazzCash ? "jazzcash_transfer" : "easypaisa_transfer";

      const pkPayBody = {
        order_id: orderId,
        amount: Number(amount).toFixed(2),
        currency: "PKR",
        method: method,
        customer_name: playerUid ? `FF_${playerUid}` : (body.customer_name || "FreeFire Player"),
        customer_phone: cleanMobile,
        customer_email: body.customer_email || (playerUid ? `player_${playerUid}@topup.com` : "customer@topup.com"),
        notify_url: callbackUrl,
        return_url: returnUrl,
      };

      const rawJsonBody = JSON.stringify(pkPayBody);
      const signature = generatePKPaySignature(rawJsonBody, pkApiSecret);

      console.log("Sending PK Pay (Sunpay) Pay-in request:", rawJsonBody);

      let responseData = null;
      let paymentUrl = null;

      try {
        const response = await fetch(`${pkBaseUrl}/payins`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Api-Key": pkApiKey,
            "X-Signature": signature,
          },
          body: rawJsonBody,
        });

        const rawText = await response.text();
        console.log("PK Pay raw response:", response.status, rawText);
        try {
          responseData = JSON.parse(rawText);
        } catch (e) {}

        if (responseData && (responseData.status === "success" || responseData.code === 200 || responseData.code === 0)) {
          paymentUrl = responseData.data?.payment_url || responseData.data?.checkout_url || responseData.payment_url;
        }
      } catch (e) {
        console.error("PK Pay API exception:", e);
      }

      if (paymentUrl) {
        return res.status(200).json({
          success: true,
          paymentUrl: paymentUrl,
          checkoutUrl: paymentUrl,
          orderId: responseData?.data?.order_id || orderId,
          orderNo: responseData?.data?.transaction_id,
          amount: responseData?.data?.amount || String(pkPayBody.amount),
        });
      } else {
        const errorMsg =
          responseData?.errors?.currency?.[0] ||
          responseData?.message ||
          responseData?.msg ||
          "PK Pay (Sunpay) payment gateway error. Please try again.";
        return res.status(200).json({
          success: false,
          error: errorMsg,
        });
      }
    }

    // ============================================
    // Bangladesh Gateway: BD Pay / Sunpay (bKash / Nagad)
    // ============================================
    if (isBangladesh) {
      const bdApiKey = process.env.BDPAY_API_KEY || process.env.SUNPAY_API_KEY || "eb0659540352f2e722ee47f04a578eabd092f8918db57e59b7f9037e0d0972db";
      const bdApiSecret = process.env.BDPAY_API_SECRET || process.env.SUNPAY_API_SECRET || "88cd4af04ebdc69d92467c81090fa2f8ee3a6f3c4bd97327b7c01706dec586a2";
      const bdMerchantId = process.env.BDPAY_MERCHANT_ID || process.env.SUNPAY_MERCHANT_ID || "96094632";
      const bdBaseUrl = process.env.BDPAY_BASE_URL || "https://bd.ttpay.buzz/api/public/v1";

      const orderId = `ORDER_BDT_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const returnUrl = `${appBaseUrl}/?status=success&orderId=${orderId}`;

      // Clean mobile format (e.g. 017XXXXXXXX or default 01711223344)
      let cleanMobile = (body.mobile || body.customer_phone || "").replace(/[^\d]/g, "");
      if (cleanMobile.length === 10 && cleanMobile.startsWith("1")) {
        cleanMobile = "0" + cleanMobile;
      }
      if (!cleanMobile || cleanMobile.length !== 11 || !cleanMobile.startsWith("01")) {
        cleanMobile = "01711223344";
      }

      const bdPayBody = {
        order_id: orderId,
        amount: Math.round(Number(amount)),
        currency: "BDT",
        method: paymentMethod === "nagad" ? "nagad" : "bkash",
        customer_name: playerUid ? `FF_${playerUid}` : (body.customer_name || "FreeFire Player"),
        customer_phone: cleanMobile,
        customer_email: body.customer_email || (playerUid ? `player_${playerUid}@topup.com` : "customer@topup.com"),
        notify_url: callbackUrl,
        return_url: returnUrl,
      };

      const rawJsonBody = JSON.stringify(bdPayBody);
      const signature = generateBDPaySignature(rawJsonBody, bdApiSecret);

      console.log("Sending BD Pay (Sunpay) Pay-in request:", rawJsonBody);

      let responseData = null;
      let paymentUrl = null;

      try {
        const response = await fetch(`${bdBaseUrl}/payins`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Api-Key": bdApiKey,
            "X-Signature": signature,
          },
          body: rawJsonBody,
        });

        const rawText = await response.text();
        console.log("BD Pay raw response:", response.status, rawText);
        try {
          responseData = JSON.parse(rawText);
        } catch (e) {}

        if (responseData && (responseData.status === "success" || responseData.code === 200)) {
          paymentUrl = responseData.data?.payment_url || responseData.data?.checkout_url || responseData.payment_url;
        }
      } catch (e) {
        console.error("BD Pay API exception:", e);
      }

      if (paymentUrl) {
        return res.status(200).json({
          success: true,
          paymentUrl: paymentUrl,
          checkoutUrl: paymentUrl,
          orderId: responseData?.data?.order_id || orderId,
          orderNo: responseData?.data?.transaction_id,
          amount: responseData?.data?.amount || String(bdPayBody.amount),
        });
      } else {
        const errorMsg =
          responseData?.errors?.currency?.[0] ||
          responseData?.message ||
          responseData?.msg ||
          "BD Pay (Sunpay) payment gateway error. Please try again.";
        return res.status(200).json({
          success: false,
          error: errorMsg,
        });
      }
    }

    // ============================================
    // India Gateway: WatchPays (UPI)
    // ============================================
    const merchantId = process.env.WATCHPAYS_MERCHANT_ID || "100666060";
    const apiKey = process.env.WATCHPAYS_API_KEY || "c76ec04f7b270339aaa05d66c71aed94";
    const gatewayApiUrl = "https://api.watchpays.com/v1/create";

    const formattedAmount = Number(amount).toFixed(2);
    const merchantOrderNo = `ORD${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const extraData = playerUid ? `UID_${playerUid}` : `Diamonds_${diamonds || ""}`;

    const signParams = {
      amount: formattedAmount,
      callback_url: callbackUrl,
      merchant_id: merchantId,
      merchant_order_no: merchantOrderNo,
    };

    const signature = generateWatchPaysSignature(signParams, apiKey);

    const requestPayload = {
      merchant_id: merchantId,
      api_key: apiKey,
      amount: formattedAmount,
      merchant_order_no: merchantOrderNo,
      callback_url: callbackUrl,
      extra: extraData,
      signature: signature,
    };

    let responseData = null;
    let paymentUrl = null;

    try {
      const response = await fetch(gatewayApiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestPayload),
      });

      const rawText = await response.text();
      try {
        responseData = JSON.parse(rawText);
      } catch (e) {}

      if (responseData && responseData.success && responseData.payment_url) {
        paymentUrl = responseData.payment_url;
      }
    } catch (e) {
      console.error("WatchPays API exception:", e);
    }

    if (paymentUrl) {
      return res.status(200).json({
        success: true,
        paymentUrl: paymentUrl,
        checkoutUrl: paymentUrl,
        merchantOrderNo: responseData?.merchant_order_no || merchantOrderNo,
        amount: responseData?.amount || formattedAmount,
      });
    } else {
      return res.status(200).json({
        success: false,
        error: responseData?.message || "Payment gateway error. Please try again.",
      });
    }
  } catch (error) {
    console.error("Order creation exception:", error);
    return res.status(500).json({
      success: false,
      error: error?.message || "Internal server error creating payment order",
    });
  }
}
