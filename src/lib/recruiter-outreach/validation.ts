import { z } from 'zod';

const optionalNullableString = z.string().nullable().optional();

export const ProspeoErrorResponseSchema = z
  .object({
    error: z.literal(true),
    error_code: optionalNullableString,
    message: optionalNullableString,
    filter_error: z.unknown().optional(),
  })
  .passthrough();

export const ProspeoAccountInformationResponseSchema = z.object({
  error: z.literal(false),
  response: z.object({
    current_plan: z.string().default('FREE'),
    current_team_members: z.coerce.number().int().nonnegative().default(1),
    remaining_credits: z.coerce.number().int().nonnegative().default(0),
    used_credits: z.coerce.number().int().nonnegative().default(0),
    next_quota_renewal_days: z.coerce.number().int().nullable().optional(),
    next_quota_renewal_date: optionalNullableString,
  }),
});

export const ProspeoEmailBlockSchema = z
  .object({
    status: optionalNullableString,
    revealed: z.boolean().nullable().optional(),
    email: optionalNullableString,
    verification_method: optionalNullableString,
    email_mx_provider: optionalNullableString,
  })
  .passthrough();

export const ProspeoLocationBlockSchema = z
  .object({
    country: optionalNullableString,
    country_code: optionalNullableString,
    state: optionalNullableString,
    city: optionalNullableString,
    timezone: optionalNullableString,
  })
  .passthrough();

export const ProspeoPersonObjectSchema = z
  .object({
    person_id: z.string().min(1),
    first_name: optionalNullableString,
    last_name: optionalNullableString,
    full_name: optionalNullableString,
    headline: optionalNullableString,
    current_job_title: optionalNullableString,
    current_job_key: optionalNullableString,
    linkedin_url: optionalNullableString,
    skills: z.array(z.string()).nullable().optional(),
    email: ProspeoEmailBlockSchema.nullable().optional(),
    location: ProspeoLocationBlockSchema.nullable().optional(),
  })
  .passthrough();

export const ProspeoCompanyObjectSchema = z
  .object({
    company_id: optionalNullableString,
    company_oid: optionalNullableString,
    name: optionalNullableString,
    website: optionalNullableString,
    linkedin_url: optionalNullableString,
    industry: optionalNullableString,
    headcount: z.coerce.number().nullable().optional(),
  })
  .passthrough();

export const ProspeoSearchPersonRequestSchema = z.object({
  page: z.number().int().min(1).max(1000).optional().default(1),
  filters: z
    .object({
      company: z
        .object({
          names: z
            .object({
              include: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
              exclude: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
            })
            .optional(),
          websites: z
            .object({
              include: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
              exclude: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
            })
            .optional(),
        })
        .optional(),
      person_job_title: z
        .object({
          include: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
          exclude: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
          match_mode: z.enum(['CONTAINS', 'EXACT', 'SIMILAR']).optional(),
        })
        .optional(),
      person_department: z
        .object({
          include: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
          exclude: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
        })
        .optional(),
      person_seniority: z
        .object({
          include: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
          exclude: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
        })
        .optional(),
      person_location_search: z
        .object({
          include: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
          exclude: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
        })
        .optional(),
      person_contact_details: z
        .object({
          email: z.array(z.string().trim().min(1)).max(10).optional(),
          mobile: z.array(z.string().trim().min(1)).max(10).optional(),
          operator: z.enum(['AND', 'OR']).optional(),
        })
        .optional(),
    })
    .refine(
      (f) => Boolean(f.company || f.person_job_title || f.person_department || f.person_location_search),
      'At least one search filter must be provided.',
    ),
});

export const ProspeoSearchPersonResponseSchema = z.object({
  error: z.literal(false),
  free: z.boolean().optional().default(false),
  results: z
    .array(
      z.object({
        person: ProspeoPersonObjectSchema,
        company: ProspeoCompanyObjectSchema.nullable().optional(),
      }),
    )
    .default([]),
  pagination: z
    .object({
      current_page: z.coerce.number().int().default(1),
      per_page: z.coerce.number().int().default(25),
      total_page: z.coerce.number().int().default(0),
      total_count: z.coerce.number().int().default(0),
    })
    .optional(),
});

export const ProspeoEnrichPersonRequestSchema = z.object({
  only_verified_email: z.boolean().optional().default(true),
  enrich_mobile: z.boolean().optional().default(false),
  only_verified_mobile: z.boolean().optional().default(false),
  data: z
    .object({
      person_id: z.string().trim().min(1).optional(),
      first_name: z.string().trim().min(1).max(120).optional(),
      last_name: z.string().trim().min(1).max(120).optional(),
      full_name: z.string().trim().min(1).max(200).optional(),
      linkedin_url: z.string().trim().min(1).max(500).optional(),
      email: z.string().trim().email().max(320).optional(),
      company_name: z.string().trim().min(1).max(200).optional(),
      company_website: z.string().trim().min(1).max(255).optional(),
      company_linkedin_url: z.string().trim().min(1).max(500).optional(),
    })
    .refine(
      (d) =>
        Boolean(
          d.person_id ||
            d.linkedin_url ||
            d.email ||
            ((d.first_name || d.full_name) && (d.company_name || d.company_website)),
        ),
      'At least one valid person identifier is required for enrichment.',
    ),
});

export const ProspeoEnrichPersonResponseSchema = z.object({
  error: z.literal(false),
  free_enrichment: z.boolean().optional().default(false),
  person: ProspeoPersonObjectSchema.nullable().optional(),
  company: ProspeoCompanyObjectSchema.nullable().optional(),
});

export const OutreachRegisterJobsSchema = z.object({
  jobs: z
    .array(
      z.object({
        public_slug: z.string().trim().min(1).max(300),
        external_id: z.string().trim().max(200).nullable().optional(),
        title: z.string().trim().min(1).max(300),
        company: z.string().trim().max(200).nullable().optional(),
        company_slug: z.string().trim().max(200).nullable().optional(),
        location: z.string().trim().max(250).nullable().optional(),
        url: z.string().trim().max(1000).nullable().optional(),
        apply_url: z.string().trim().max(1000).nullable().optional(),
        source_url: z.string().trim().max(1000).nullable().optional(),
        description: z.string().max(25000).nullable().optional(),
        category: z.string().trim().max(120).nullable().optional(),
      }),
    )
    .min(1)
    .max(25),
});

const singleLineSubject = z
  .string()
  .trim()
  .min(1, 'Email subject is required.')
  .max(200, 'Subject must be 200 characters or fewer.')
  .refine((v) => !/[\r\n]/.test(v), 'Subject must be a single line.');

export const OutreachSaveDraftSchema = z.object({
  jobSlug: z.string().trim().min(1).max(300),
  jobTitle: z.string().trim().min(1).max(300),
  companyName: z.string().trim().max(200).nullable().optional(),
  recruiterContactId: z.string().uuid().nullable().optional(),
  recipientEmail: z
    .string()
    .trim()
    .email('Enter a valid recipient email address.')
    .max(320)
    .refine((v) => !/[\r\n]/.test(v), 'Invalid email format.')
    .nullable()
    .optional(),
  recipientName: z.string().trim().max(120).nullable().optional(),
  subject: singleLineSubject,
  bodyText: z
    .string()
    .trim()
    .min(20, 'Email body must be at least 20 characters.')
    .max(15000, 'Email body must be 15,000 characters or fewer.'),
  clientRequestId: z.string().uuid().optional(),
});

export const OutreachSendEmailSchema = z.object({
  jobSlug: z.string().trim().min(1).max(300),
  jobTitle: z.string().trim().min(1).max(300),
  companyName: z.string().trim().max(200).nullable().optional(),
  recruiterContactId: z.string().uuid().nullable().optional(),
  recipientEmail: z
    .string()
    .trim()
    .min(1, 'Recipient email is required.')
    .email('Enter a valid recipient email address.')
    .max(320)
    .refine((v) => !/[\r\n]/.test(v), 'Invalid email format.'),
  recipientName: z.string().trim().max(120).nullable().optional(),
  subject: singleLineSubject,
  bodyText: z
    .string()
    .trim()
    .min(20, 'Email body must be at least 20 characters.')
    .max(15000, 'Email body must be 15,000 characters or fewer.'),
  confirmedByUser: z.literal(true, {
    message: 'Explicit user confirmation is required before sending an email.',
  }),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const OutreachSuppressionSchema = z.object({
  email: z.string().trim().email().max(320),
  reason: z.enum(['unsubscribed', 'bounced', 'blocked', 'manual_opt_out', 'spam_complaint']),
  notes: z.string().trim().max(500).nullable().optional(),
});

export const OutreachDirectDiscoverSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('company'),
      companyName: z.string().trim().max(200).optional(),
      companyDomain: z.string().trim().max(255).optional(),
      targetRole: z.string().trim().max(150).optional(),
    })
    .refine(
      (v) => Boolean(v.companyName?.trim() || v.companyDomain?.trim()),
      'Enter a company name or company website/domain.',
    ),
  z.object({
    mode: z.literal('current_jobs'),
    query: z.string().trim().max(150).optional(),
    limit: z.number().int().min(1).max(10).optional().default(5),
  }),
]);
