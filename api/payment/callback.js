import crypto from "crypto";

function verifySunpayWebhook(rawBody, signature, secret) {
  if (!signature || !rawBody) return false;
  try {
    const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch (e) {
    return false;
  }
}
const verifyBDPayWebhook = verifySunpayWebhook;
const verifyPKPayWebhook = verifySunpayWebhook;

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Signature");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method === "GET") {
    return res.status(200).json({ status: "OK", message: "Payment webhook endpoint is active" });
  }

  try {
    const rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    console.log("Payment Webhook received:", JSON.stringify(body, null, 2));

    const bdpaySecret = process.env.BDPAY_API_SECRET || process.env.SUNPAY_API_SECRET || "88cd4af04ebdc69d92467c81090fa2f8ee3a6f3c4bd97327b7c01706dec586a2";
    const pkpaySecret = process.env.PKPAY_API_SECRET || process.env.SUNPAY_PK_API_SECRET || "3de7a8960a77d1e5bdff2a7399a5515e8a5d9952dff44ae6c09b5756def5c7d1";
    const signature = req.headers["x-signature"] || req.headers["X-Signature"];

    if (body.currency === "PKR" || body.payment_method === "jazzcash_transfer" || body.payment_method === "easypaisa_transfer" || body.method === "jazzcash_transfer" || body.method === "easypaisa_transfer" || body.payment_method === "jazzcash_qr" || body.payment_method === "easypaisa_qr" || body.method === "jazzcash_qr" || body.method === "easypaisa_qr") {
      const isValid = verifyPKPayWebhook(rawBody, signature, pkpaySecret);
      console.log(`PK Pay (Sunpay) signature verification: ${isValid ? "VALID" : "INVALID"}`);
      if (body.status === "success") {
        console.log(`Order ${body.order_id} marked as SUCCESS. Amount: ${body.amount} PKR.`);
      }
    } else if (body.currency === "BDT" || body.payment_method === "bkash" || body.payment_method === "nagad") {
      const isValid = verifyBDPayWebhook(rawBody, signature, bdpaySecret);
      console.log(`BD Pay (Sunpay) signature verification: ${isValid ? "VALID" : "INVALID"}`);
      if (body.status === "success") {
        console.log(`Order ${body.order_id} marked as SUCCESS. Amount: ${body.amount} BDT.`);
      }
    } else if (body.event === "payin.updated") {
      // General SunPay event
      const isPk = body.currency === "PKR";
      const isValid = verifySunpayWebhook(rawBody, signature, isPk ? pkpaySecret : bdpaySecret);
      console.log(`SunPay signature verification: ${isValid ? "VALID" : "INVALID"}`);
      if (body.status === "success") {
        console.log(`Order ${body.order_id} marked as SUCCESS. Amount: ${body.amount} ${body.currency}.`);
      }
    }

    // Always respond 200 OK so the payment provider marks the callback as acknowledged
    return res.status(200).send("OK");
  } catch (err) {
    console.error("Webhook processing error:", err);
    return res.status(200).send("OK");
  }
}
