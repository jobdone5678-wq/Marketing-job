export interface WorkExperience {
  id: string;
  company: string;
  role: string;
  location?: string;
  start?: string;
  end?: string;
  current?: boolean;
  achievements: string[];
}

export interface ProjectEntry {
  id: string;
  name: string;
  link?: string;
  start?: string;
  end?: string;
  description?: string;
}

export interface EducationEntry {
  id: string;
  degree: string;
  institution: string;
  year?: string;
  month?: string;
  yearOnly?: boolean;
}

export interface ScreeningAnswers {
  authorized_countries: string[];
  visa_sponsorship_needed: 'yes' | 'no' | '';
  willing_to_relocate: 'yes' | 'no' | '';
  age_18_or_older: 'yes' | 'no' | '';
  privacy_consent: 'yes' | 'no' | '';
  notice_period_days: string;
  desired_salary_amount: string;
  desired_salary_currency: string;
  desired_salary_period: 'year' | 'month' | 'day' | 'hour' | '';
  country_specific_answers: Record<string, string>;
}

export interface FieldProvenanceEntry {
  source:
    | 'manual'
    | 'screening_pref'
    | 'resume_confirmed'
    | 'resume_draft'
    | 'answer_bank'
    | 'inferred_suggestion';
  documentId?: string;
  evidence?: string;
  confidence?: number;
  confirmationStatus: 'confirmed' | 'draft' | 'conflicting' | 'cleared';
  updatedAt: string;
  revision?: number;
}

export interface ResumeConflict {
  field: string;
  label: string;
  currentValue: unknown;
  incomingValue: unknown;
  documentId?: string;
  evidence?: string;
}

export interface CandidateContacts {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  links: string[];
}

export interface CandidateLocation {
  workFormat: string[];
  whereBased: string;
  regions: string[];
  countries: string[];
  openToRelocation: boolean | null;
  timezone: string;
}

export interface CandidateProfileState {
  version?: number;
  dateOfBirth?: string | null;
  photoUrl: string | null;
  cv: {
    documentId?: string | null;
    contentHash?: string | null;
    filename: string;
    uploadedAt: string | null;
    rawText: string;
    sizeFormatted: string;
    atsReadable: boolean;
    needsOcr?: boolean;
    ocrUsed?: boolean;
    yearsExperience: number | null;
  } | null;
  headline: string;
  summary: string;
  roles: string[];
  seniorities: string[];
  jobLanguages: string[];
  contacts: CandidateContacts;
  location: CandidateLocation;
  skills: string[];
  excludedSkills: string[];
  excludedSources: string[];
  excludedCompanies: string[];
  workHistory: WorkExperience[];
  projects: ProjectEntry[];
  education: EducationEntry[];
  languages: string[];
  certifications: string[];
  screeningAnswers: ScreeningAnswers;
  fieldProvenance?: Record<string, FieldProvenanceEntry>;
  explicitlyClearedFields?: string[];
  pendingConflicts?: ResumeConflict[];
}
