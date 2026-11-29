import express from "express";
import path from "path";
import crypto from "crypto";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";

dotenv.config();

// Helper to generate WatchPays MD5 signature according to official specification
function generateWatchPaysSignature(
  params: Record<string, string>,
  apiKey: string
): string {
  // 1. Filter out empty/null values
  const filtered: Record<string, string> = {};
  for (const key of Object.keys(params)) {
    if (params[key] !== undefined && params[key] !== null && params[key] !== "") {
      filtered[key] = String(params[key]);
    }
  }

  // 2. Sort keys alphabetically
  const sortedKeys = Object.keys(filtered).sort();

  // 3. Build query string: k1=v1&k2=v2&...&
  let signStr = "";
  for (const k of sortedKeys) {
    signStr += `${k}=${filtered[k]}&`;
  }

  // 4. Append API key: key=API_KEY
  signStr += `key=${apiKey}`;

  // 5. MD5 hash
  return crypto.createHash("md5").update(signStr).digest("hex");
}

// Helper to generate BD Pay / PK Pay (Sunpay) HMAC-SHA256 signature
function generateSunpaySignature(rawJsonBody: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(rawJsonBody, "utf8").digest("hex");
}
const generateBDPaySignature = generateSunpaySignature;
const generatePKPaySignature = generateSunpaySignature;

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // API Route: Free Fire UID Checker Proxy
  app.get("/api/verify-uid", async (req, res) => {
    try {
      const uid = (req.query.uid as string || "").trim();
      if (!uid || !/^\d{5,14}$/.test(uid)) {
        return res.status(400).json({
          error: true,
          status: 400,
          msg: "Invalid Free Fire UID. UID must be 5 to 14 numeric digits.",
        });
      }

      const apiKey =
        process.env.RAPIDAPI_KEY || "b9172a8c93msh580d2723f591e4bp1b75a7jsnbe815744d293";
      const rapidApiHost = "id-game-checker.p.rapidapi.com";
      const targetUrl = `https://${rapidApiHost}/ff-global/${encodeURIComponent(uid)}`;

      const response = await fetch(targetUrl, {
        method: "GET",
        headers: {
          "x-rapidapi-key": apiKey,
          "x-rapidapi-host": rapidApiHost,
          "content-type": "application/json",
        },
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || !data || data.error === true || !data.data?.username) {
        return res.status(200).json({
          error: true,
          status: 404,
          msg: "Player UID not found",
          data: null,
        });
      }

      return res.json(data);
    } catch (err: any) {
      console.error("Error verifying Free Fire UID:", err);
      return res.status(500).json({
        error: true,
        status: 500,
        msg: err?.message || "Internal server error connecting to game checker",
      });
    }
  });

  // Payment Create Order Endpoint (BD Pay / Sunpay for BD, PK Pay / Sunpay for PK, WatchPays for IN)
  app.post("/api/payment/create-order", async (req, res) => {
    try {
      const { amount, playerUid, diamonds, country, currency, paymentMethod, mobile, cnic } = req.body;

      if (!amount) {
        return res.status(400).json({ success: false, error: "Amount is required" });
      }

      const host = req.get("host") || "localhost:3000";
      const isHttps = !host.includes("localhost") && (req.protocol === "https" || req.headers["x-forwarded-proto"] === "https");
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
        let cleanMobile = ((mobile || req.body.customer_phone || "") as string).replace(/[^\d]/g, "");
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
          customer_name: playerUid ? `FF_${playerUid}` : (req.body.customer_name || "FreeFire Player"),
          customer_phone: cleanMobile,
          customer_email: req.body.customer_email || (playerUid ? `player_${playerUid}@topup.com` : "customer@topup.com"),
          notify_url: callbackUrl,
          return_url: returnUrl,
        };

        const rawJsonBody = JSON.stringify(pkPayBody);
        const signature = generatePKPaySignature(rawJsonBody, pkApiSecret);

        console.log("Sending PK Pay (Sunpay) Pay-in request:", rawJsonBody);

        let responseData: any = null;
        let paymentUrl: string | null = null;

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
        } catch (e: any) {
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
        let cleanMobile = ((req.body.mobile || req.body.customer_phone || "") as string).replace(/[^\d]/g, "");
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
          customer_name: playerUid ? `FF_${playerUid}` : (req.body.customer_name || "FreeFire Player"),
          customer_phone: cleanMobile,
          customer_email: req.body.customer_email || (playerUid ? `player_${playerUid}@topup.com` : "customer@topup.com"),
          notify_url: callbackUrl,
          return_url: returnUrl,
        };

        const rawJsonBody = JSON.stringify(bdPayBody);
        const signature = generateBDPaySignature(rawJsonBody, bdApiSecret);

        console.log("Sending BD Pay (Sunpay) Pay-in request:", rawJsonBody);

        let responseData: any = null;
        let paymentUrl: string | null = null;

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
        } catch (e: any) {
          console.error("BD Pay API exception:", e);
        }

        if (paymentUrl) {
          return res.json({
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
      const merchantId = process.env.WATCHPAYS_MERCHANT_ID || "100555238";
      const apiKey = process.env.WATCHPAYS_API_KEY || "8f0b68cd9c73c0db0131d86da6def792";
      const gatewayApiUrl = "https://api.watchpays.com/v1/create";

      // Format amount strictly with 2 decimals as required
      const formattedAmount = Number(amount).toFixed(2);
      const merchantOrderNo = `ORD${Date.now()}${Math.floor(100 + Math.random() * 900)}`;

      const extraData = playerUid ? `UID_${playerUid}` : `Diamonds_${diamonds || ""}`;

      // Only 4 params in signature per WatchPays PHP spec
      const signParams: Record<string, string> = {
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

      console.log("Sending WatchPays Pay-in order request:", {
        merchant_id: merchantId,
        amount: formattedAmount,
        merchant_order_no: merchantOrderNo,
        signature,
      });

      const response = await fetch(gatewayApiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(requestPayload),
      });

      const rawText = await response.text();
      let responseData: any = null;

      try {
        responseData = JSON.parse(rawText);
      } catch (e) {
        console.warn("WatchPays response is not JSON:", rawText);
      }

      if (responseData && responseData.payment_url) {
        return res.json({
          success: true,
          paymentUrl: responseData.payment_url,
          merchantOrderNo: responseData.merchant_order_no || merchantOrderNo,
          orderNo: responseData.order_no,
          amount: responseData.amount || formattedAmount,
        });
      }

      if (responseData && responseData.success === false) {
        return res.status(400).json({
          success: false,
          error: responseData.message || responseData.error || "WatchPays payment creation failed",
        });
      }

      // If text error or specific message
      if (!response.ok) {
        return res.status(response.status).json({
          success: false,
          error: rawText || "WatchPays Gateway returned an error",
        });
      }

      return res.json({
        success: true,
        data: responseData || rawText,
        paymentUrl: responseData?.payment_url || null,
      });
    } catch (error: any) {
      console.error("Payment order creation exception:", error);
      return res.status(500).json({
        success: false,
        error: error?.message || "Internal server error creating payment order",
      });
    }
  });

  // WatchPays Callback / Webhook Endpoint
  app.post("/api/payment/callback", (req, res) => {
    console.log("WatchPays Webhook Callback received:", req.body);
    // Return success acknowledgement to WatchPays
    res.json({ success: true, status: "OK" });
  });

  // Health check endpoint
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // Vite middleware for development vs static files for production
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Free Fire Store server running on port ${PORT}`);
  });
}

startServer();