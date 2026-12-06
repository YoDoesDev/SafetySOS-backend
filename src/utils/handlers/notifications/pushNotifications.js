const { admin } = require("../../middleware/firebaseVerify.js");
const { getMessaging } = require("firebase-admin/messaging");
const { db } = require("../../data/database.js");
const logger = require("../../middleware/logger.js");
const { createRecord } = require("../data/createRecord.js");
const { updateRecord } = require("../data/updateRecord.js");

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
const MAX_MULTICAST_TOKENS = 500;

const toPushText = (value, fallback, maxLength) =>
  (typeof value === "string" && value.trim() ? value.trim() : fallback).slice(0, maxLength);

const registerPushToken = async (userId, deviceId, rawToken, platform = "android") => {
  try {
    if (!Number.isInteger(userId) || typeof deviceId !== "string" || !deviceId.trim()) {
      return { success: false, reason: "Not authenticated." };
    }

    const token = typeof rawToken === "string" ? rawToken.trim() : "";
    if (token.length < 32 || token.length > 4096) {
      return { success: false, reason: "Invalid push token." };
    }
    if (!["android", "ios", "web"].includes(platform)) {
      return { success: false, reason: "Invalid platform." };
    }

    const cleanDeviceId = deviceId.trim();

    // An FCM token can move to a different account/device after account changes.
    const { data: tokenRows, error: lookupError } = await db
      .from("user_fcm_tokens")
      .select("id, user_id, device_id")
      .eq("fcm_token", token);
    if (lookupError) throw lookupError;

    const conflictingIds = (tokenRows || [])
      .filter((row) => row.user_id !== userId || row.device_id !== cleanDeviceId)
      .map((row) => row.id);

    if (conflictingIds.length) {
      const { error: deleteError } = await db
        .from("user_fcm_tokens")
        .delete()
        .in("id", conflictingIds);
      if (deleteError) throw deleteError;
    }

    const { data: existingRow, error: deviceLookupError } = await db
      .from("user_fcm_tokens")
      .select("id")
      .eq("user_id", userId)
      .eq("device_id", cleanDeviceId)
      .maybeSingle();
    if (deviceLookupError) throw deviceLookupError;

    const tokenFields = {
      fcm_token: token,
      platform,
      updated_at: new Date().toISOString(),
    };

    const saveResult = existingRow
      ? await updateRecord("user_fcm_tokens", existingRow.id, tokenFields)
      : await createRecord("user_fcm_tokens", {
          user_id: userId,
          device_id: cleanDeviceId,
          ...tokenFields,
        });

    if (!saveResult.result) {
      return { success: false, reason: saveResult.reason || "Could not register notifications." };
    }

    return { success: true };
  } catch (error) {
    logger.error("[pushNotifications.registerPushToken] " + error.message);
    return { success: false, reason: "Could not register notifications." };
  }
};

const removeDevicePushTokens = async (userId, deviceId) => {
  if (!Number.isInteger(userId) || typeof deviceId !== "string" || !deviceId.trim()) return;

  try {
    const { error } = await db
      .from("user_fcm_tokens")
      .delete()
      .eq("user_id", userId)
      .eq("device_id", deviceId.trim());
    if (error) throw error;
  } catch (error) {
    logger.error("[pushNotifications.removeDevicePushTokens] " + error.message);
  }
};

const sendPushToUser = async (userId, type, details = {}) => {
  try {
    const config = NOTIFICATION_CONFIG[type];
    if (!Number.isInteger(userId) || !config) return;

    const { data: rows, error } = await db
      .from("user_fcm_tokens")
      .select("fcm_token")
      .eq("user_id", userId);
    if (error) throw error;

    const tokens = [...new Set((rows || []).map((row) => row.fcm_token).filter(Boolean))];
    if (!tokens.length) {
      logger.warn(`[pushNotifications.sendPushToUser] No tokens found for user=${userId}, type=${type}`);
      return;
    }

    logger.info(`[pushNotifications.sendPushToUser] Sending type=${type} to user=${userId}; tokenCount=${tokens.length}`);

    const safeDetails = details && typeof details === "object" ? details : {};
    const title = toPushText(safeDetails.title, config.title, MAX_TITLE_LENGTH);
    const body = toPushText(safeDetails.body, config.body, MAX_BODY_LENGTH);
    const data = { type, title, body };
    for (const key of ["senderId", "linkId", "threadId", "messageId"]) {
      if (safeDetails[key] !== undefined && safeDetails[key] !== null) {
        data[key] = String(safeDetails[key]);
      }
    }

    const staleTokens = [];
    let successCount = 0;
    let failureCount = 0;
    for (let start = 0; start < tokens.length; start += MAX_MULTICAST_TOKENS) {
      const batch = tokens.slice(start, start + MAX_MULTICAST_TOKENS);
      const result = await getMessaging(admin.app()).sendEachForMulticast({
        tokens: batch,
        notification: { title, body },
        data,
        android: {
          priority: "high",
          notification: { channelId: config.channelId },
        },
      });

      successCount += result.successCount;
      failureCount += result.failureCount;

      result.responses.forEach((response, index) => {
        const code = response.error?.code;
        if (code === "messaging/registration-token-not-registered" ||
            code === "messaging/invalid-registration-token") {
          staleTokens.push(batch[index]);
        } else if (!response.success) {
          logger.warn(`[pushNotifications.sendPushToUser] FCM failed for user=${userId}; code=${code}; message=${response.error?.message || "unknown error"}`);
        }
      });
    }

    logger.info(`[pushNotifications.sendPushToUser] FCM result for user=${userId}, type=${type}: success=${successCount}, failure=${failureCount}`);

    if (staleTokens.length) {
      const { error: cleanupError } = await db
        .from("user_fcm_tokens")
        .delete()
        .in("fcm_token", [...new Set(staleTokens)]);
      if (cleanupError) logger.warn("[pushNotifications.cleanup] " + cleanupError.message);
    }
  } catch (error) {
    logger.error("[pushNotifications.sendPushToUser] " + error.message);
  }
};

module.exports = { registerPushToken, removeDevicePushTokens, sendPushToUser };
