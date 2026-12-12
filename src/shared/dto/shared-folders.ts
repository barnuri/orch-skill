import { z } from "zod";

const name = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/, "name must be 1-30 chars of a-z, 0-9 and -");

export const SharedFolderInputSchema = z
  .object({
    name,
    hostPath: z.string().min(1).max(1000),
    mountPath: z.string().min(1).max(1000),
    readOnly: z.literal(true),
    purpose: z.string().trim().min(1).max(200),
    exclude: z.array(z.string().max(300)).max(50).optional(),
    wire: z
      .object({
        opencodeConfigDir: z.string().max(300).optional(),
        skillsDir: z.string().max(300).optional(),
        instructions: z.array(z.string().max(300)).max(20).optional(),
      })
      .optional(),
  })
  .strict();

export const SharedFolderNameParamsSchema = z.object({ name });

export const SharedFolderReasonSchema = z.object({ code: z.string(), message: z.string() });

export const SharedFolderValidationSchema = z.object({
  ok: z.boolean(),
  reasons: z.array(SharedFolderReasonSchema),
  warnings: z.array(z.string()).default([]),
  bytes: z.number().nullable().optional(),
  files: z.number().nullable().optional(),
});

export const SharedFolderSchema = SharedFolderInputSchema.extend({ validation: SharedFolderValidationSchema.optional() });

export const SharedFolderListSchema = z.object({
  configFile: z.string().optional(),
  allowedRoots: z.array(z.string()),
  strategy: z.string(),
  maxMiB: z.number(),
  folders: z.array(SharedFolderSchema),
});

export type SharedFolderInput = z.infer<typeof SharedFolderInputSchema>;
export type SharedFolderValidation = z.infer<typeof SharedFolderValidationSchema>;
export type SharedFolderList = z.infer<typeof SharedFolderListSchema>;
