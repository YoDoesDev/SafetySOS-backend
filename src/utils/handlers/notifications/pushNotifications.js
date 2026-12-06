const admin = require("../../middleware/firebaseVerify.js");
const { db } = require("../../data/database.js");
const logger = require("../../middleware/logger.js");
const { updateRecord } = require("../data/updateRecord.js");
// const { deleteRecordsBy } = require("../data/deleteRecordsBy.js");
const { deleteRecord } = require("../data/deleteRecord.js");

const NOTIFICATION_CONFIG = {
  chat_request: {
    channelId: "resq_chat_requests",
    title: "New chat request",
    body: "Someone sent you a chat request.",
  },
  chat_request_accepted: {
    channelId: "resq_chat_requests",
    title: "Chat request accepted",
    body: "Your chat request was accepted.",
  },
  message: {
    channelId: "resq_messages",
    title: "New message",
    body: "You have a new message.",
  },
  emergency: {
    channelId: "resq_emergency",
    title: "Emergency alert",
    body: "A ResQ contact needs help.",
  },
};

const MAX_TITLE_LENGTH = 100;
const MAX_BODY_LENGTH = 500;

const toPushText = (value, fallback, maxLength) =>
  (typeof value === "string" && value.trim() ? value.trim() : fallback).slice(0, maxLength);

const registerPushToken = async (userId, deviceId, rawToken, platform = "android") => {
  try {
    if (!Number.isInteger(userId) || typeof deviceId !== "string" || !deviceId) {
      return { success: false, reason: "Not authenticated." };
    }
    if (typeof rawToken !== "string" || rawToken.length < 32 || rawToken.length > 4096) {
      return { success: false, reason: "Invalid push token." };
    }
    if (!["android", "ios", "web"].includes(platform)) {
      return { success: false, reason: "Invalid platform." };
    }

    const token = rawToken.trim();
    // FCM tokens rotate. A token belongs to one current account/device only.
    const removeResult = await deleteRecordsBy("user_fcm_tokens", "fcm_token", token);
    if (!removeResult.result) return { success: false, reason: removeResult.reason };

    const saveResult = await updateRecord("user_fcm_tokens", {
      user_id: userId,
      device_id: deviceId,
      fcm_token: token,
      platform,
      updated_at: new Date().toISOString(),
    });
    if (!saveResult.result) return { success: false, reason: saveResult.reason };
    return { success: true };
  } catch (error) {
    logger.error("[pushNotifications.registerPushToken] " + error.message);
    return { success: false, reason: "Could not register notifications." };
  }
};

const removeDevicePushTokens = async (userId, deviceId) => {
  if (!Number.isInteger(userId) || typeof deviceId !== "string" || !deviceId) return;
  const result = await deleteRecord("user_fcm_tokens", userId, deviceId);
  if (!result.result) logger.error("[pushNotifications.removeDevicePushTokens] " + result.reason);
};

const sendPushToUser = async (userId, type, details = {}) => {
  try {
    const config = NOTIFICATION_CONFIG[type];
    if (!Number.isInteger(userId) || !config) return;

    // A user can have multiple registered devices, so fetch all their tokens.
    // getRecord() is for a single row and is not suitable for this lookup.
    const { data: rows, error } = await db
      .from("user_fcm_tokens")
      .select("fcm_token")
      .eq("user_id", userId);
    if (error) throw error;
    const tokens = [...new Set((rows || []).map((row) => row.fcm_token).filter(Boolean))];
    if (!tokens.length) return;

    const title = toPushText(details.title, config.title, MAX_TITLE_LENGTH);
    const body = toPushText(details.body, config.body, MAX_BODY_LENGTH);
    const data = { type, title, body };
    for (const key of ["senderId", "linkId", "threadId", "messageId"]) {
      if (details[key] !== undefined && details[key] !== null) {
        data[key] = String(details[key]);
      }
    }

    const result = await admin.messaging().sendEachForMulticast({
      tokens,
      notification: { title, body },
      data,
      android: {
        priority: "high",
        notification: { channelId: config.channelId },
      },
    });

    const staleTokens = [];
    result.responses.forEach((response, index) => {
      const code = response.error?.code;
      if (code === "messaging/registration-token-not-registered" ||
          code === "messaging/invalid-registration-token") {
        staleTokens.push(tokens[index]);
      } else if (!response.success) {
        logger.warn("[pushNotifications.sendPushToUser] FCM send failed: " + code);
      }
    });

    if (staleTokens.length) {
      const cleanup = await deleteRecordsBy("user_fcm_tokens", "fcm_token", staleTokens);
      if (!cleanup.result) logger.warn("[pushNotifications.cleanup] " + cleanup.reason);
    }
  } catch (error) {
    logger.error("[pushNotifications.sendPushToUser] " + error.message);
  }
};

module.exports = { registerPushToken, removeDevicePushTokens, sendPushToUser };
