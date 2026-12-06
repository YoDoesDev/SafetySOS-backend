// Put at: src/utils/handlers/chat/chatHandlers.js
//
// All chat-related socket events live here, so websockets.js stays small.
// websockets.js calls registerChatHandlers(socket, { guard, emitToUser })
// once per connected socket.
//
// This file contains NO database code. It receives an event, calls a service
// (chatLinks.js -> Supabase, messageQueue.js -> Redis), then notifies people.

const { sendRequest, respondToLink, listLinks, areLinked } = require("./chatLinks.js");
const {
  enqueueMessage,
  getPending,
  ackMessages,
  markMessagesRead,
  getMessageStatuses,
} = require("./messageQueue.js");
const {
  registerPushToken,
  sendPushToUser,
} = require("../notifications/pushNotifications.js");

const registerChatHandlers = (socket, { guard, emitToUser }) => {
  // These come from the verified token, never from anything the client sends
  const { userId, username, deviceId } = socket.data.user;

  socket.on(
    "register_push_token",
    guard(socket, async (data, ack) => {
      ack(
        await registerPushToken(
          userId,
          deviceId,
          data?.token,
          data?.platform || "android"
        )
      );
    })
  );

  /* ================= CHAT LINKS (requests) ================= */

  // app -> server: { username }
  socket.on(
    "link_request",
    guard(socket, async (data, ack) => {
      const r = await sendRequest(userId, data?.username);
      if (!r.success) return ack(r);

      // Knock on the other user's door (if offline, they'll see it via list_links)
      emitToUser(r.otherUserId, "link_update", {
        linkId: r.linkId,
        status: r.status,
        user: { userId, username },
      });

      if (r.status === "pending") {
        void sendPushToUser(r.otherUserId, "chat_request", {
          title: "New chat request",
          body: `${username} sent you a chat request.`,
          senderId: userId,
          linkId: r.linkId,
        });
      } else if (r.status === "accepted") {
        // Sending a request back to someone who already requested us accepts their request.
        void sendPushToUser(r.otherUserId, "chat_request_accepted", {
          title: "Chat request accepted",
          body: `${username} accepted your chat request.`,
          senderId: userId,
          linkId: r.linkId,
        });
      }

      ack({ success: true, linkId: r.linkId, status: r.status });
    })
  );

  // app -> server: { linkId, action: "accept" | "decline" | "block" | "unblock" }
  socket.on(
    "link_respond",
    guard(socket, async (data, ack) => {
      const r = await respondToLink(
        userId,
        Number(data?.linkId),
        data?.action
      );

      if (!r.success) return ack(r);

      // Only accepts are announced. Declines and blocks stay silent.
      if (r.status === "accepted") {
        emitToUser(r.otherUserId, "link_update", {
          linkId: r.linkId,
          status: "accepted",
          user: { userId, username },
        });

        void sendPushToUser(r.otherUserId, "chat_request_accepted", {
          title: "Chat request accepted",
          body: `${username} accepted your chat request.`,
          senderId: userId,
          linkId: r.linkId,
        });
      }

      ack({ success: true, linkId: r.linkId, status: r.status });
    })
  );

  // app -> server: no data. Call right after connecting.
  socket.on(
    "list_links",
    guard(socket, async (_data, ack) => {
      ack(await listLinks(userId));
    })
  );

  /* ================= MESSAGES ================= */

  // app -> server: { to: <userId>, clientId: "<uuid>", text: "hello" }
  // The ack means "the server accepted it", NOT "the other person received it".
  socket.on(
    "send_message",
    guard(socket, async (data, ack) => {
      const to = Number(data?.to);

      if (!Number.isInteger(to) || to === userId) {
        return ack({ success: false, reason: "Invalid recipient." });
      }

      // Only accepted links can message. Same vague error for "not linked" and
      // "blocked", so nobody learns whether they were blocked.
      if (!(await areLinked(userId, to))) {
        return ack({
          success: false,
          reason: "You can't message this user.",
        });
      }

      const r = await enqueueMessage({
        from: userId,
        fromUsername: username,
        to,
        clientId: data?.clientId,
        text: data?.text,
      });

      if (!r.success) return ack(r);

      // Push live. If the receiver is offline nobody hears it, but the message
      // is safe in the queue and arrives via pending_messages.
      // A duplicate means the sender is retrying, so don't push it twice.
      if (!r.duplicate) {
        emitToUser(to, "new_message", r.message);

        void sendPushToUser(to, "message", {
          title: username || "New message",
          body: r.message?.text || data?.text || "You have a new message.",
          senderId: userId,
          messageId: r.messageId,
          threadId: r.message?.threadId,
        });
      }

      ack({ success: true, messageId: r.messageId });
    })
  );

  // app -> server: no data. Call right after connecting (and after list_links).
  socket.on(
    "pending_messages",
    guard(socket, async (_data, ack) => {
      ack(await getPending(userId)); // { success, messages: [...] }
    })
  );

  // app -> server: { ids: ["1:abc", ...] }
  // Send this AFTER the messages are saved in the phone's local database.
  socket.on(
    "message_ack",
    guard(socket, async (data, ack) => {
      const result = await ackMessages(userId, data?.ids);

      if (result.success) {
        const bySender = new Map();

        for (const item of result.delivered || []) {
          if (!item.clientId) continue;

          const ids = bySender.get(item.senderId) || [];
          ids.push(item.clientId);
          bySender.set(item.senderId, ids);
        }

        for (const [senderId, clientIds] of bySender) {
          emitToUser(senderId, "message_status", {
            clientIds,
            status: 2,
          });
        }
      }

      ack(result);
    })
  );

  // app -> server: { ids: ["<senderId>:<clientId>", ...] }
  // Called once the recipient opens/views the conversation.
  socket.on(
    "messages_read",
    guard(socket, async (data, ack) => {
      const result = await markMessagesRead(userId, data?.ids);

      if (result.success) {
        const bySender = new Map();

        for (const item of result.read || []) {
          if (!item.clientId) continue;

          const ids = bySender.get(item.senderId) || [];
          ids.push(item.clientId);
          bySender.set(item.senderId, ids);
        }

        for (const [senderId, clientIds] of bySender) {
          emitToUser(senderId, "message_status", {
            clientIds,
            status: 3,
          });
        }
      }

      ack(result);
    })
  );

  // app -> server after reconnect: { clientIds: ["<uuid>", ...] }
  socket.on(
    "sync_message_status",
    guard(socket, async (data, ack) => {
      ack(await getMessageStatuses(userId, data?.clientIds));
    })
  );
};

module.exports = { registerChatHandlers };