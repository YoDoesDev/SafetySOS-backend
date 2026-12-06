const { z } = require("zod");

/**
 * Global Table Schemas Configurations
 * - keys: Columns used for database lookups and building Redis cache keys.
 * - validator: The Zod schema that enforces type-safety and field constraints.
 */
 
const TABLE_SCHEMAS = {
  users: {
    keys: ["userId", "username", "phoneNo"],
    validator: z.object({
      userId: z.number().int().positive().optional(),
      uid: z.string().trim(), 
      username: z
        .string()
        .trim()
        .min(3, "Username must be at least 3 characters long")
        .max(30, "Username cannot exceed 30 characters"), 
        
      phoneNo: z
        .string()
        .trim()
        .min(10, "Phone number must be at least 10 digits")
        .max(15, "Phone number cannot exceed 15 digits"),
        
      passwordHash: z.string().min(1, "Password hash cannot be empty")
    })
  },
  chat_links: {
    keys: ["id"],
    filters: ["id", "requester_id", "receiver_id", "status", "blocked_by"],
    validator: z.object({
      id: z.number().int().positive().optional(),
      requester_id: z.number().int().positive(),
      receiver_id: z.number().int().positive(),
      status: z.enum(["pending", "accepted", "blocked"]).default("pending"),
      blocked_by: z.number().int().positive().nullable().optional(),
      created_at: z.string().datetime({ offset: true }).optional(),
      updated_at: z.string().datetime({ offset: true }).optional(),
    }).refine((link) => link.requester_id !== link.receiver_id, {
      message: "A user cannot create a chat link with themselves.",
      path: ["receiver_id"],
    }),
  },
  user_fcm_tokens: {
    keys: ["id"],
    filters: ["id", "user_id", "device_id", "fcm_token"],
    conflictKeys: ["user_id", "device_id"],
    validator: z.object({
      id: z.number().int().positive().optional(),
      user_id: z.number().int().positive(),
      device_id: z.string().trim().min(1).max(128),
      fcm_token: z.string().trim().min(32).max(4096),
      platform: z.enum(["android", "ios", "web"]).default("android"),
      created_at: z.string().datetime({ offset: true }).optional(),
      updated_at: z.string().datetime({ offset: true }).optional(),
    })
  }
};

module.exports = TABLE_SCHEMAS;
