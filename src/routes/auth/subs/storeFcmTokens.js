const express = require("express");
const router = express.Router();

const authMiddleware = require("../../../utils/middleware/authMiddleware.js");
const ratelimiter = require("../../../utils/middleware/ratelimit/auth.js");
const logger = require("../../../utils/middleware/logger.js");
const {
  registerPushToken,
} = require("../../../utils/handlers/notifications/pushNotifications.js");

router.post(
  "/auth/store-fcm-tokens",
  ratelimiter,
  authMiddleware,
  async (req, res) => {
    try {
      const userId = Number(req.user?.userId);
      const deviceId = req.user?.deviceId;
      const { token, platform = "android" } = req.body || {};

      if (
        !Number.isInteger(userId) ||
        typeof deviceId !== "string" ||
        !deviceId
      ) {
        return res.status(401).json({
          success: false,
          reason: "Authenticated device information is missing.",
        });
      }

      if (
        typeof token !== "string" ||
        token.trim().length < 32 ||
        token.length > 4096
      ) {
        return res.status(400).json({
          success: false,
          reason: "Invalid push token.",
        });
      }

      const result = await registerPushToken(
        userId,
        deviceId,
        token,
        platform
      );

      if (!result.success) {
        return res.status(400).json(result);
      }

      return res.status(200).json({ success: true });
    } catch (error) {
      logger.error("[auth/store-fcm-tokens] " + error.stack);
      return res.status(500).json({
        success: false,
        reason: "Could not register push notifications.",
      });
    }
  }
);

module.exports = router;