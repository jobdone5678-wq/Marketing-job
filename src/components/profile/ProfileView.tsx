'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { toast } from 'sonner';
import {
  User,
  Tags,
  Briefcase,
  ClipboardList,
  Camera,
  ArrowUp,
  Plus,
  Sparkles,
  FileText,
  CheckCircle2,
  Trash2,
  ExternalLink,
  Pencil,
  Save,
  RotateCcw,
  Loader2,
  AlertCircle,
  ChevronDown,
  ShieldCheck,
} from 'lucide-react';
import {
  COUNTRIES,
  POPULAR_COUNTRY_CODES,
  LOCATION_STARTING_COUNTRIES,
} from '@/lib/profile/countries';
import { birthDateAge } from '@/lib/profile/birth-date';
import { CountryFlag } from '@/components/ui/country-flag';
import {
  POPULAR_ROLES,
  ALL_ROLES,
  SENIORITY_LEVELS,
  WORK_FORMAT_OPTIONS,
  POPULAR_JOB_LANGUAGES,
  getAllTimezones,
} from '@/lib/profile/roles-data';
import {
  POPULAR_SKILLS,
  POPULAR_COMPANIES_TO_AVOID,
  POPULAR_SOURCES_TO_AVOID,
} from '@/lib/profile/skills-data';
import {
  loadLocalProfile,
  saveLocalProfile,
  fetchRemoteProfile,
  persistProfileToServerDetailed,
  clearLocalProfile,
  clearRemoteProfile,
  DEFAULT_PROFILE,
  type EligibilityDraft,
} from '@/lib/profile/profile-store';
import {
  mergeResumeExtractionWithProvenance,
  resolveResumeConflict,
  trackManualProfileEdits,
} from '@/lib/profile/provenance';
import type {
  CandidateProfileState,
  WorkExperience,
  ProjectEntry,
  EducationEntry,
  ScreeningAnswers,
} from '@/lib/profile/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { DemographicPreferences } from '@/lib/profile/demographic-preferences';
import {
  Chip,
  Dropdown,
  DropdownOption,
  Field,
  Group,
  Section,
  Tag,
  selectClass,
  textareaClass,
} from '@/components/profile/profile-ui';

const AiProviderSettings = dynamic(
  () => import('@/components/candidate/ai-provider-settings').then((m) => m.AiProviderSettings),
  { loading: () => <p role="status">Loading AI settings…</p> }
);
const DemographicPreferencesSection = dynamic(
  () => import('@/components/profile/DemographicPreferencesSection').then((m) => m.DemographicPreferencesSection),
  { loading: () => <p role="status">Loading preferences…</p> }
);

const LANGUAGE_FLAG_MAP: Record<string, string> = {
  English: 'gb',
  German: 'de',
  French: 'fr',
  Spanish: 'es',
  Hindi: 'in',
  Mandarin: 'cn',
  Chinese: 'cn',
  Japanese: 'jp',
  Portuguese: 'pt',
  Arabic: 'sa',
  Russian: 'ru',
  Italian: 'it',
  Dutch: 'nl',
  Polish: 'pl',
  Korean: 'kr',
  Swedish: 'se',
  Turkish: 'tr',
  Ukrainian: 'ua',
  Vietnamese: 'vn',
  Indonesian: 'id',
  Greek: 'gr',
  Czech: 'cz',
  Romanian: 'ro',
  Danish: 'dk',
  Finnish: 'fi',
  Norwegian: 'no',
  Hungarian: 'hu',
  Hebrew: 'il',
  Thai: 'th',
};

const REMOTE_REGIONS = [
  'Worldwide',
  'North America',
  'LATAM',
  'Europe',
  'UK',
  'MENA',
  'Africa',
  'APAC',
  'CIS',
];

/** A conflicting résumé value as readable text rather than JSON. */
function describeValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Empty';
  if (Array.isArray(value)) return value.map(describeValue).join(', ') || 'Empty';
  if (typeof value === 'object') {
    return Object.entries(value)
      .filter(([key, entry]) => key !== 'id' && typeof entry !== 'object' && entry !== '')
      .map(([, entry]) => String(entry))
      .join(' · ');
  }
  return String(value);
}

export function ProfileView() {
  const [profile, setProfile] = useState<CandidateProfileState>(DEFAULT_PROFILE);
  const [activeTab, setActiveTab] = useState<'profile' | 'skills' | 'experience' | 'screening' | 'demographics' | 'ai'>('profile');

  useEffect(() => {
    let active = true;
    const tab = new URLSearchParams(window.location.search).get('tab');
    if (
      tab === 'profile' ||
      tab === 'skills' ||
      tab === 'experience' ||
      tab === 'screening' ||
      tab === 'demographics' ||
      tab === 'ai'
    ) {
      void Promise.resolve().then(() => {
        if (active) setActiveTab(tab);
      });
    }
    return () => {
      active = false;
    };
  }, []);
  const [demographicsConfigured, setDemographicsConfigured] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'unsaved' | 'saving' | 'error'>('saved');
  const [saveMessage, setSaveMessage] = useState<string>('All changes saved');

  // Resume Parsing States
  const [isParsingCv, setIsParsingCv] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseSuccessMessage, setParseSuccessMessage] = useState<string | null>(null);

  const [eligibilityDraft, setEligibilityDraft] = useState<EligibilityDraft>({});
  const screeningForReview = {
    ...profile.screeningAnswers,
    ...eligibilityDraft,
    country_specific_answers: {
      ...profile.screeningAnswers.country_specific_answers,
      ...eligibilityDraft.country_specific_answers,
    },
  };

  // Search States
  const [roleSearch, setRoleSearch] = useState('');
  const [showRoleDropdown, setShowRoleDropdown] = useState(false);

  const [skillSearch, setSkillSearch] = useState('');
  const [avoidSkillSearch, setAvoidSkillSearch] = useState('');
  const [avoidSourceSearch, setAvoidSourceSearch] = useState('');
  const [avoidCompanySearch, setAvoidCompanySearch] = useState('');

  const [countrySearch, setCountrySearch] = useState('');
  const [showCountryDropdown, setShowCountryDropdown] = useState(false);

  const [languageSearch, setLanguageSearch] = useState('');
  const [showLanguageDropdown, setShowLanguageDropdown] = useState(false);

  const [locationCountrySearch, setLocationCountrySearch] = useState('');
  const [showLocationCountryDropdown, setShowLocationCountryDropdown] = useState(false);

  // Experience forms state
  const [addingJob, setAddingJob] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [jobForm, setJobForm] = useState<Partial<WorkExperience>>({
    company: '',
    role: '',
    location: '',
    start: '',
    end: '',
    current: false,
    achievements: [''],
  });

  const [addingProject, setAddingProject] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [projectForm, setProjectForm] = useState<Partial<ProjectEntry>>({
    name: '',
    link: '',
    start: '',
    end: '',
    description: '',
  });

  // Education entry state matching NextKinHR
  const [newEduDegree, setNewEduDegree] = useState('');
  const [newEduInstitution, setNewEduInstitution] = useState('');
  const [newEduMonth, setNewEduMonth] = useState('');
  const [newEduYear, setNewEduYear] = useState('');
  const [newEduYearOnly, setNewEduYearOnly] = useState(false);

  // Languages & Certifications state
  const [newLang, setNewLang] = useState('');
  const [newCert, setNewCert] = useState('');

  // Refs
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // Available Timezones
  const allTimezones = useMemo(() => getAllTimezones(), []);

  // Load profile on mount
  useEffect(() => {
    void Promise.resolve().then(() => {
      const local = loadLocalProfile();
      const hasLocalContent = Boolean(
        local.cv?.filename || local.contacts.fullName || local.skills.length > 0 || local.workHistory.length > 0
      );
      if (!hasLocalContent) {
        setProfile(DEFAULT_PROFILE);
        clearLocalProfile();
      } else {
        setProfile(local);
      }
    });

    void fetchRemoteProfile().then((remote) => {
      if (
        remote &&
        (remote.cv?.filename ||
          remote.contacts.fullName ||
          remote.skills.length > 0 ||
          remote.workHistory.length > 0)
      ) {
        setProfile(remote);
      } else {
        setProfile(DEFAULT_PROFILE);
      }
    });

    void fetch('/api/v1/me/demographic-preferences', { credentials: 'include', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        const prefs = body?.demographic_preferences as DemographicPreferences | undefined;
        if (prefs?.enabled && prefs.answers && Object.keys(prefs.answers).length > 0) {
          setDemographicsConfigured(true);
        }
      })
      .catch(() => {});
  }, []);

  // Local draft updater: changes are held in React state + localStorage until Save Profile is clicked.
  const updateProfile = (updater: (prev: CandidateProfileState) => CandidateProfileState) => {
    setProfile((prev) => {
      const next = trackManualProfileEdits(prev, updater(prev));
      saveLocalProfile(next);
      return next;
    });
    setSaveStatus('unsaved');
    setSaveMessage('Unsaved changes — click Save Profile to sync to Supabase');
  };

  const updateEligibilityDraft = (updater: (draft: EligibilityDraft) => EligibilityDraft) => {
    setEligibilityDraft(updater);
    setSaveStatus('unsaved');
    setSaveMessage('Unsaved changes — click Save Profile to sync to Supabase');
  };

  // Explicit Save & Sync to Supabase via POST /api/v1/me/profile/save
  const handleSaveProfile = async () => {
    if (saveStatus === 'saving') return;
    setSaveStatus('saving');
    setSaveMessage('Saving & syncing to Supabase...');
    const id = toast.loading('Saving profile…');

    const hasDraftEligibility = Object.keys(eligibilityDraft).length > 0;
    const profileToSave: CandidateProfileState = hasDraftEligibility
      ? { ...profile, screeningAnswers: screeningForReview }
      : profile;

    const result = await persistProfileToServerDetailed(
      profileToSave,
      hasDraftEligibility ? eligibilityDraft : undefined,
      { explicitSave: true },
    );

    if (result.ok) {
      setProfile((prev) => ({
        ...prev,
        ...(typeof result.version === 'number' ? { version: result.version } : {}),
        ...(hasDraftEligibility ? { screeningAnswers: screeningForReview } : {}),
      }));
      if (hasDraftEligibility) {
        setEligibilityDraft({});
      }
      if (result.syncWarnings?.length) {
        setSaveStatus('error');
        setSaveMessage(`Saved with sync warnings: ${result.syncWarnings[0]}`);
        toast.warning('Profile saved with sync warnings', { id, description: result.syncWarnings[0] });
      } else {
        setSaveStatus('saved');
        setSaveMessage('Saved & synced to Supabase');
        toast.success('Profile saved', { id });
      }
    } else {
      setSaveStatus('error');
      const message = result.error || (result.conflict
        ? 'Reload the latest profile before retrying.'
        : 'Your changes are still in the local draft.');
      setSaveMessage(message);
      toast.error(result.conflict ? 'Profile changed elsewhere' : 'Could not save profile', { id, description: message });
    }
  };

  // Completion calculation (Tab dot indicators)
  const tabAttention = useMemo(() => {
    return {
      profile: !profile.cv || profile.roles.length === 0,
      skills: profile.skills.length === 0,
      experience: profile.workHistory.length === 0 && profile.education.length === 0,
      screening: profile.screeningAnswers.authorized_countries.length === 0,
    };
  }, [profile]);

  // Handle Photo upload
  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      updateProfile((p) => ({ ...p, photoUrl: result }));
      toast.info('Photo added to draft', { description: 'Click Save Profile to keep it.' });
    };
    reader.onerror = () => toast.error('Could not read the profile photo');
    reader.readAsDataURL(file);
  };

  const resetProfile = async (deletingResume: boolean) => {
    if (saveStatus === 'saving') return;
    const pending = deletingResume ? 'Deleting résumé…' : 'Resetting profile…';
    setSaveStatus('saving');
    setSaveMessage(pending);
    const id = toast.loading(pending);
    if (!(await clearRemoteProfile())) {
      const message = deletingResume ? 'Could not delete résumé' : 'Could not reset profile';
      setSaveStatus('error');
      setSaveMessage(message);
      toast.error(message, { id, description: 'Your current profile and draft are still available.' });
      return;
    }
    setProfile(DEFAULT_PROFILE);
    setEligibilityDraft({});
    clearLocalProfile();
    setParseSuccessMessage(null);
    setParseError(null);
    const message = deletingResume ? 'Résumé deleted and profile fields cleared' : 'Profile reset';
    setSaveStatus('saved');
    setSaveMessage(message);
    toast.success(message, { id });
  };

  const handleClearProfile = () => {
    if (window.confirm('Are you sure you want to clear all profile details and start fresh?')) void resetProfile(false);
  };
  const handleDeleteCv = () => void resetProfile(true);

  // Handle CV upload with automatic PDF/DOCX parsing
  const handleCvUpload = async (file: File) => {
    setIsParsingCv(true);
    setParseError(null);
    setParseSuccessMessage(null);
    const id = toast.loading('Reading résumé…');

    try {
      const formData = new FormData();
      formData.append('resume', file);

      const response = await fetch('/api/resumes/parse', {
        method: 'POST',
        body: formData,
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to parse resume document.');
      }

      const parsed: CandidateProfileState = data.profile;

      updateProfile((prev) =>
        mergeResumeExtractionWithProvenance(prev, parsed, {
          documentId: data.documentId ?? parsed.cv?.documentId ?? null,
          incomingProvenance: data.fieldProvenance,
        }),
      );

      const storageNote = data.storagePersisted
        ? ' Original file uploaded for attachment.'
        : data.storageWarning
          ? ` (${data.storageWarning})`
          : '';
      setParseSuccessMessage(
        `Resume parsed! Extracted details for "${parsed.contacts.fullName || 'Candidate'}", ${parsed.skills.length} skills, and ${parsed.workHistory.length} work entries.${storageNote} Review or fill remaining fields below, then click Save Profile to save & sync to Supabase.`
      );
      if (data.storageWarning) {
        toast.warning('Résumé parsed with a storage warning', { id, description: data.storageWarning });
      } else {
        toast.success('Résumé ready to review', { id, description: 'Click Save Profile to keep the extracted details.' });
      }
    } catch (err) {
      console.error('Resume parse error:', err);
      const message = err instanceof Error ? err.message : 'Please upload a valid PDF or DOCX.';
      setParseError(message);
      toast.error('Could not read résumé', { id, description: message });
    } finally {
      setIsParsingCv(false);
    }
  };

  // Roles toggle
  const toggleRole = (roleLabel: string) => {
    updateProfile((p) => {
      const has = p.roles.includes(roleLabel);
      if (has) return { ...p, roles: p.roles.filter((r) => r !== roleLabel) };
      if (p.roles.length >= 10) return p;
      return { ...p, roles: [...p.roles, roleLabel] };
    });
  };

  // Seniority Level toggle
  const toggleSeniority = (level: string) => {
    updateProfile((p) => {
      const has = p.seniorities.includes(level);
      return {
        ...p,
        seniorities: has ? p.seniorities.filter((s) => s !== level) : [...p.seniorities, level],
      };
    });
  };

  // Job Language toggle
  const toggleJobLanguage = (lang: string) => {
    updateProfile((p) => {
      const has = p.jobLanguages.includes(lang);
      return {
        ...p,
        jobLanguages: has ? p.jobLanguages.filter((l) => l !== lang) : [...p.jobLanguages, lang],
      };
    });
  };

  // Work Format toggle
  const toggleWorkFormat = (format: string) => {
    updateProfile((p) => {
      const has = p.location.workFormat.includes(format);
      return {
        ...p,
        location: {
          ...p.location,
          workFormat: has
            ? p.location.workFormat.filter((f) => f !== format)
            : [...p.location.workFormat, format],
        },
      };
    });
  };

  // Skills
  const addSkill = (skill: string) => {
    const trimmed = skill.trim();
    if (!trimmed) return;
    updateProfile((p) => {
      if (p.skills.some((s) => s.toLowerCase() === trimmed.toLowerCase())) return p;
      return { ...p, skills: [...p.skills, trimmed] };
    });
    setSkillSearch('');
  };

  const removeSkill = (skill: string) => {
    updateProfile((p) => ({ ...p, skills: p.skills.filter((s) => s !== skill) }));
  };

  // Exclusions
  const addExcludedSkill = (skill: string) => {
    const t = skill.trim();
    if (!t) return;
    updateProfile((p) => ({
      ...p,
      excludedSkills: p.excludedSkills.includes(t) ? p.excludedSkills : [...p.excludedSkills, t],
    }));
    setAvoidSkillSearch('');
  };

  const removeExcludedSkill = (skill: string) => {
    updateProfile((p) => ({ ...p, excludedSkills: p.excludedSkills.filter((s) => s !== skill) }));
  };

  const addExcludedSource = (src: string) => {
    const t = src.trim();
    if (!t) return;
    updateProfile((p) => ({
      ...p,
      excludedSources: p.excludedSources.includes(t) ? p.excludedSources : [...p.excludedSources, t],
    }));
    setAvoidSourceSearch('');
  };

  const removeExcludedSource = (src: string) => {
    updateProfile((p) => ({ ...p, excludedSources: p.excludedSources.filter((s) => s !== src) }));
  };

  const addExcludedCompany = (comp: string) => {
    const t = comp.trim();
    if (!t) return;
    updateProfile((p) => ({
      ...p,
      excludedCompanies: p.excludedCompanies.includes(t) ? p.excludedCompanies : [...p.excludedCompanies, t],
    }));
    setAvoidCompanySearch('');
  };

  const removeExcludedCompany = (comp: string) => {
    updateProfile((p) => ({ ...p, excludedCompanies: p.excludedCompanies.filter((s) => s !== comp) }));
  };

  // Screening Answers
  const toggleCountry = (code: string) => {
    updateEligibilityDraft((draft) => {
      const countries = draft.authorized_countries ?? profile.screeningAnswers.authorized_countries;
      return {
        ...draft,
        authorized_countries: countries.includes(code) ? countries.filter((c) => c !== code) : [...countries, code],
      };
    });
  };

  const updateScreeningField = <K extends keyof ScreeningAnswers>(key: K, val: ScreeningAnswers[K]) => {
    updateProfile((p) => ({
      ...p,
      screeningAnswers: {
        ...p.screeningAnswers,
        [key]: val,
      },
    }));
  };

  const tabs = [
    { id: 'profile', label: 'Profile', icon: User, attention: tabAttention.profile },
    { id: 'skills', label: 'Skills', icon: Tags, attention: tabAttention.skills },
    { id: 'experience', label: 'Experience', icon: Briefcase, attention: tabAttention.experience },
    { id: 'screening', label: 'Application answers', icon: ClipboardList, attention: tabAttention.screening },
    { id: 'demographics', label: 'Demographics', icon: ShieldCheck, attention: !demographicsConfigured },
    { id: 'ai', label: 'AI settings', icon: Sparkles, attention: false },
  ] as const;

  // Demographics and AI settings save themselves; the bar is only for unsaved profile edits there.
  const showSaveBar =
    (activeTab !== 'demographics' && activeTab !== 'ai') || saveStatus !== 'saved';

  const birthAge = profile.dateOfBirth ? birthDateAge(profile.dateOfBirth) : null;
  const basedCountries = profile.location.countries || [];
  const visibleCountryCodes = [...basedCountries];
  for (const code of LOCATION_STARTING_COUNTRIES) {
    if (!visibleCountryCodes.includes(code) && visibleCountryCodes.length < 8) {
      visibleCountryCodes.push(code);
    }
  }

  const toggleBasedCountry = (code: string) => {
    updateProfile((p) => {
      const list = p.location.countries || [];
      const next = list.includes(code) ? list.filter((c) => c !== code) : [...list, code];
      return { ...p, location: { ...p.location, countries: next } };
    });
  };

  const toggleRegion = (region: string) => {
    updateProfile((p) => {
      const current = p.location.regions || [];
      if (region === 'Worldwide') {
        return { ...p, location: { ...p.location, regions: ['Worldwide'] } };
      }
      const filtered = current.filter((r) => r !== 'Worldwide');
      const next = filtered.includes(region)
        ? filtered.filter((r) => r !== region)
        : [...filtered, region];
      return { ...p, location: { ...p.location, regions: next.length === 0 ? ['Worldwide'] : next } };
    });
  };

  const setContact = (key: 'fullName' | 'email' | 'phone' | 'location', value: string) =>
    updateProfile((p) => ({ ...p, contacts: { ...p.contacts, [key]: value } }));

  const addLanguage = () => {
    const value = newLang.trim();
    if (!value) return;
    updateProfile((p) => ({ ...p, languages: [...p.languages, value] }));
    setNewLang('');
  };

  const addCertification = () => {
    const value = newCert.trim();
    if (!value) return;
    updateProfile((p) => ({ ...p, certifications: [...p.certifications, value] }));
    setNewCert('');
  };

  const onEnter = (action: () => void) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    action();
  };

  const closeJobForm = () => {
    setAddingJob(false);
    setEditingJobId(null);
  };

  const saveJob = () => {
    if (!jobForm.company && !jobForm.role) {
      toast.warning('Enter a company or job title');
      return;
    }
    if (editingJobId) {
      updateProfile((p) => ({
        ...p,
        workHistory: p.workHistory.map((j) =>
          j.id === editingJobId ? ({ ...j, ...jobForm } as WorkExperience) : j
        ),
      }));
    } else {
      const job: WorkExperience = {
        id: String(Date.now()),
        company: jobForm.company || 'Company',
        role: jobForm.role || 'Role',
        location: jobForm.location,
        start: jobForm.start,
        end: jobForm.end,
        current: !jobForm.end || jobForm.end.toLowerCase().includes('present'),
        achievements: jobForm.achievements || [],
      };
      updateProfile((p) => ({ ...p, workHistory: [job, ...p.workHistory] }));
    }
    closeJobForm();
    toast.info('Job updated in profile draft', { description: 'Click Save Profile to sync your changes.' });
  };

  const closeProjectForm = () => {
    setAddingProject(false);
    setEditingProjectId(null);
  };

  const saveProject = () => {
    if (!projectForm.name) {
      toast.warning('Enter a project name');
      return;
    }
    if (editingProjectId) {
      updateProfile((p) => ({
        ...p,
        projects: p.projects.map((pr) =>
          pr.id === editingProjectId ? ({ ...pr, ...projectForm } as ProjectEntry) : pr
        ),
      }));
    } else {
      const project: ProjectEntry = {
        id: String(Date.now()),
        name: projectForm.name,
        link: projectForm.link,
        description: projectForm.description,
      };
      updateProfile((p) => ({ ...p, projects: [project, ...p.projects] }));
    }
    closeProjectForm();
    toast.info('Project updated in profile draft', { description: 'Click Save Profile to sync your changes.' });
  };

  const addEducation = () => {
    if (!newEduDegree.trim() && !newEduInstitution.trim()) {
      toast.warning('Enter a degree or institution');
      return;
    }
    const entry: EducationEntry = {
      id: String(Date.now()),
      degree: newEduDegree,
      institution: newEduInstitution,
      year: newEduYearOnly ? newEduYear : newEduMonth || newEduYear || '',
      yearOnly: newEduYearOnly,
    };
    updateProfile((p) => ({ ...p, education: [...p.education, entry] }));
    toast.info('Education added to profile draft', { description: 'Click Save Profile to sync your changes.' });
    setNewEduDegree('');
    setNewEduInstitution('');
    setNewEduMonth('');
    setNewEduYear('');
  };

  const exclusionLists = [
    {
      label: 'Skills',
      values: profile.excludedSkills,
      search: avoidSkillSearch,
      setSearch: setAvoidSkillSearch,
      add: addExcludedSkill,
      remove: removeExcludedSkill,
      suggestions: [] as readonly string[],
    },
    {
      label: 'Companies',
      values: profile.excludedCompanies,
      search: avoidCompanySearch,
      setSearch: setAvoidCompanySearch,
      add: addExcludedCompany,
      remove: removeExcludedCompany,
      suggestions: POPULAR_COMPANIES_TO_AVOID as readonly string[],
    },
    {
      label: 'Job sources',
      values: profile.excludedSources,
      search: avoidSourceSearch,
      setSearch: setAvoidSourceSearch,
      add: addExcludedSource,
      remove: removeExcludedSource,
      suggestions: POPULAR_SOURCES_TO_AVOID as readonly string[],
    },
  ];

  const answerSelect = (
    label: string,
    value: string,
    onChange: (answer: string) => void,
    hint?: string,
    className?: string
  ) => (
    <Field label={label} hint={hint} className={className}>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={selectClass}>
        <option value="">Not stated</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
    </Field>
  );

  return (
    <div className="mx-auto w-full max-w-[960px]">
      <div className="pb-4">
        <h1 className="text-foreground text-[22px] font-semibold tracking-tight">My Profile</h1>
        <p className="text-muted-foreground mt-1 text-[13px]">
          Used to fill job applications. Upload your CV first, then check the details.
        </p>
      </div>

      <nav
        className="border-border flex gap-5 overflow-x-auto border-b"
        aria-label="Profile sections"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => setActiveTab(tab.id)}
              className={`relative flex shrink-0 cursor-pointer items-center gap-1.5 pb-3 text-[13px] font-medium transition-colors ${
                active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Icon className={`size-3.5 ${active ? 'text-primary' : ''}`} />
              {tab.label}
              {tab.attention && (
                <span className="size-1.5 rounded-full bg-amber-500" role="img" aria-label="Not filled in" />
              )}
              {active && <span className="bg-primary absolute inset-x-0 bottom-0 h-0.5 rounded-t" />}
            </button>
          );
        })}
      </nav>

      <div className="space-y-4 py-5">
        {activeTab === 'profile' && (
          <>
            <Section
              title="Your CV"
              description="PDF or DOCX with selectable text, up to 10 MB. It fills your contacts, roles, skills, experience and education."
            >
              {parseSuccessMessage && (
                <div className="border-primary/25 bg-primary/5 text-foreground flex items-start gap-2 rounded-[10px] border p-3 text-[12px] leading-5">
                  <CheckCircle2 className="text-primary mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1">{parseSuccessMessage}</span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('screening')}
                    className="text-primary shrink-0 cursor-pointer font-medium underline"
                  >
                    Review application answers
                  </button>
                </div>
              )}
              {parseError && (
                <div className="border-destructive/30 bg-destructive/5 text-destructive flex items-center gap-2 rounded-[10px] border p-3 text-[12px]">
                  <AlertCircle className="size-4 shrink-0" />
                  <span>{parseError}</span>
                </div>
              )}

              {isParsingCv ? (
                <div className="well flex items-center gap-3 p-4">
                  <Loader2 className="text-primary size-5 animate-spin" />
                  <div>
                    <p className="text-foreground text-[13px] font-medium">Reading your résumé…</p>
                    <p className="text-muted-foreground text-[12px]">Filling in your profile fields.</p>
                  </div>
                </div>
              ) : profile.cv ? (
                <div className="well flex flex-wrap items-center gap-3 p-3">
                  <FileText className="text-primary size-5 shrink-0" />
                  <p className="text-foreground min-w-0 flex-1 text-[13px] font-medium">
                    Uploaded{' '}
                    {profile.cv.uploadedAt
                      ? new Date(profile.cv.uploadedAt).toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })
                      : 'recently'}
                  </p>
                  <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                    Replace
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleDeleteCv}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 /> Delete
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (e.dataTransfer.files?.[0]) handleCvUpload(e.dataTransfer.files[0]);
                  }}
                  className="border-border hover:border-primary hover:bg-muted/40 flex w-full cursor-pointer flex-col items-center gap-2 rounded-[12px] border border-dashed py-7 transition-colors"
                >
                  <ArrowUp className="text-primary size-5" />
                  <span className="text-foreground text-[13px] font-medium">
                    Drop your CV here, or <span className="text-primary underline">choose a file</span>
                  </span>
                </button>
              )}

              {profile.cv && (profile.pendingConflicts?.length ?? 0) > 0 && (
                <div className="space-y-2 rounded-[12px] border border-amber-500/30 bg-amber-500/10 p-3">
                  <p className="text-foreground text-[13px] font-medium">
                    Your new CV differs from your profile. We kept your version — choose which to use.
                  </p>
                  {(profile.pendingConflicts ?? []).map((c) => (
                    <div key={c.field} className="bg-card border-border space-y-2 rounded-[10px] border p-3">
                      <p className="text-foreground text-[13px] font-semibold">{c.label}</p>
                      <dl className="grid gap-x-3 gap-y-1 text-[12px] leading-5 sm:grid-cols-[5rem_1fr]">
                        <dt className="text-muted-foreground">Current</dt>
                        <dd className="text-foreground break-words">{describeValue(c.currentValue)}</dd>
                        <dt className="text-muted-foreground">From CV</dt>
                        <dd className="text-foreground break-words">{describeValue(c.incomingValue)}</dd>
                      </dl>
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => updateProfile((prev) => resolveResumeConflict(prev, c.field, 'keep_current'))}
                        >
                          Keep current
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          onClick={() => updateProfile((prev) => resolveResumeConflict(prev, c.field, 'accept_incoming'))}
                        >
                          Use new CV value
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.doc,.txt"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.[0]) handleCvUpload(e.target.files[0]);
                }}
              />
            </Section>

            <Section title="Basic details">
              <div className="flex flex-col gap-4 sm:flex-row">
                <div className="flex shrink-0 flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    title="Upload profile photo (JPEG, PNG or WebP, up to 6 MB)"
                    className="border-border bg-muted text-muted-foreground relative size-20 cursor-pointer overflow-hidden rounded-full border border-dashed"
                  >
                    {profile.photoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element -- a local data URL preview
                      <img src={profile.photoUrl} alt="Your photo" className="size-full object-cover" />
                    ) : (
                      <Camera className="mx-auto size-5" />
                    )}
                  </button>
                  {profile.photoUrl ? (
                    <button
                      type="button"
                      onClick={() => updateProfile((p) => ({ ...p, photoUrl: null }))}
                      className="text-muted-foreground hover:text-destructive cursor-pointer text-[11px] underline"
                    >
                      Remove
                    </button>
                  ) : (
                    <span className="text-muted-foreground text-[11px]">Add photo</span>
                  )}
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={handlePhotoUpload}
                  />
                </div>

                <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
                  <Field label="Full name">
                    <Input value={profile.contacts.fullName} onChange={(e) => setContact('fullName', e.target.value)} />
                  </Field>
                  <Field label="Email">
                    <Input
                      value={profile.contacts.email}
                      onChange={(e) => setContact('email', e.target.value)}
                      placeholder="name@example.com"
                    />
                  </Field>
                  <Field label="Phone">
                    <Input value={profile.contacts.phone} onChange={(e) => setContact('phone', e.target.value)} />
                  </Field>
                  <Field
                    label="Date of birth (optional)"
                    hint={birthAge !== null ? `Age ${birthAge} — fills date of birth and age questions` : undefined}
                  >
                    <Input
                      type="date"
                      value={profile.dateOfBirth ?? ''}
                      max={new Date().toISOString().slice(0, 10)}
                      onChange={(e) => updateProfile((p) => ({ ...p, dateOfBirth: e.target.value || null }))}
                    />
                  </Field>
                  <Field label="Headline">
                    <Input
                      value={profile.headline || ''}
                      onChange={(e) => updateProfile((p) => ({ ...p, headline: e.target.value }))}
                      placeholder="e.g. Full Stack Developer"
                    />
                  </Field>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Summary">
                  <textarea
                    rows={4}
                    value={profile.summary || ''}
                    onChange={(e) => updateProfile((p) => ({ ...p, summary: e.target.value }))}
                    placeholder="A few sentences about your experience"
                    className={textareaClass}
                  />
                </Field>
                <Field label="Links (one per line)">
                  <textarea
                    rows={4}
                    value={profile.contacts.links.join('\n')}
                    onChange={(e) => {
                      const lines = e.target.value.split('\n');
                      updateProfile((p) => ({ ...p, contacts: { ...p.contacts, links: lines } }));
                    }}
                    placeholder={'https://linkedin.com/in/…\nhttps://github.com/…'}
                    className={textareaClass}
                  />
                </Field>
              </div>
            </Section>

            <Section title="Job preferences" description="What you're looking for.">
              <Group label="Roles" hint={`${profile.roles.length}/10`}>
                <div className="relative">
                  <Input
                    aria-label="Search roles"
                    value={roleSearch}
                    onChange={(e) => setRoleSearch(e.target.value)}
                    onFocus={() => setShowRoleDropdown(true)}
                    placeholder="Search job titles, e.g. Cloud Engineer"
                  />
                  {showRoleDropdown && (
                    <Dropdown onClose={() => setShowRoleDropdown(false)}>
                      {ALL_ROLES.filter((r) => r.label.toLowerCase().includes(roleSearch.toLowerCase())).map((role) => (
                        <DropdownOption
                          key={role.id}
                          selected={profile.roles.includes(role.label)}
                          onClick={() => toggleRole(role.label)}
                        >
                          {role.label}
                        </DropdownOption>
                      ))}
                    </Dropdown>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    ...profile.roles,
                    ...POPULAR_ROLES.map((r) => r.label).filter((label) => !profile.roles.includes(label)),
                  ].map((label) => (
                    <Chip key={label} selected={profile.roles.includes(label)} onClick={() => toggleRole(label)}>
                      {label}
                    </Chip>
                  ))}
                </div>
              </Group>

              <Group label="Level" hint="Pick every level you'd take">
                <div className="flex flex-wrap gap-1.5">
                  {SENIORITY_LEVELS.map((level) => (
                    <Chip key={level} selected={profile.seniorities.includes(level)} onClick={() => toggleSeniority(level)}>
                      {level}
                    </Chip>
                  ))}
                </div>
              </Group>

              <Group label="Work format">
                <div className="flex flex-wrap gap-1.5">
                  {WORK_FORMAT_OPTIONS.map((format) => (
                    <Chip
                      key={format}
                      selected={profile.location.workFormat.includes(format)}
                      onClick={() => toggleWorkFormat(format)}
                    >
                      {format}
                    </Chip>
                  ))}
                </div>
              </Group>

              <Group label="Job languages" hint="Leave empty for any">
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowLanguageDropdown((prev) => !prev)}
                    className={`${selectClass} text-muted-foreground flex cursor-pointer items-center justify-between`}
                  >
                    Add a language
                    <ChevronDown className="size-4" />
                  </button>
                  {showLanguageDropdown && (
                    <Dropdown onClose={() => setShowLanguageDropdown(false)}>
                      <Input
                        aria-label="Filter languages"
                        value={languageSearch}
                        onChange={(e) => setLanguageSearch(e.target.value)}
                        placeholder="Filter languages"
                        className="mb-1"
                        autoFocus
                      />
                      {POPULAR_JOB_LANGUAGES.filter((lang) =>
                        lang.toLowerCase().includes(languageSearch.toLowerCase())
                      ).map((lang) => (
                        <DropdownOption
                          key={lang}
                          selected={profile.jobLanguages.includes(lang)}
                          onClick={() => toggleJobLanguage(lang)}
                        >
                          <CountryFlag code={LANGUAGE_FLAG_MAP[lang] || 'gb'} name={lang} className="size-3.5 shrink-0 rounded-full" />
                          {lang}
                        </DropdownOption>
                      ))}
                    </Dropdown>
                  )}
                </div>
                {profile.jobLanguages.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {profile.jobLanguages.map((lang) => (
                      <Tag key={lang} label={lang} onRemove={() => toggleJobLanguage(lang)}>
                        <CountryFlag code={LANGUAGE_FLAG_MAP[lang] || 'gb'} name={lang} className="size-3.5 shrink-0 rounded-full" />
                        {lang}
                      </Tag>
                    ))}
                  </div>
                )}
              </Group>
            </Section>

            <Section title="Location" description="Used for your job feed defaults and autofill. Set your city once here — it fills applications and filters jobs by country.">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Your location" hint="City, Country — also shown on applications">
                  <Input
                    value={profile.location.whereBased}
                    onChange={(e) =>
                      updateProfile((p) => ({
                        ...p,
                        contacts: { ...p.contacts, location: e.target.value },
                        location: { ...p.location, whereBased: e.target.value },
                      }))
                    }
                    placeholder="e.g. Hyderabad, India"
                  />
                </Field>
                <Field label="Timezone">
                  <select
                    value={profile.location.timezone}
                    onChange={(e) =>
                      updateProfile((p) => ({ ...p, location: { ...p.location, timezone: e.target.value } }))
                    }
                    className={selectClass}
                  >
                    {allTimezones.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <Group label="Remote regions" hint="Regions you'd accept remote work from — filters your job feed">
                <div className="flex flex-wrap gap-1.5">
                  {REMOTE_REGIONS.map((region) => (
                    <Chip
                      key={region}
                      selected={
                        region === 'Worldwide'
                          ? (profile.location.regions || []).includes('Worldwide') ||
                            (profile.location.regions || []).length === 0
                          : (profile.location.regions || []).includes(region)
                      }
                      onClick={() => toggleRegion(region)}
                    >
                      {region}
                    </Chip>
                  ))}
                </div>
              </Group>

              <Group label="Preferred job countries" hint="Specific countries you want to see jobs from">
                <div className="relative">
                  <Input
                    aria-label="Search countries"
                    value={locationCountrySearch}
                    onChange={(e) => setLocationCountrySearch(e.target.value)}
                    onFocus={() => setShowLocationCountryDropdown(true)}
                    placeholder={`Search ${COUNTRIES.length} countries`}
                  />
                  {showLocationCountryDropdown && (
                    <Dropdown onClose={() => setShowLocationCountryDropdown(false)}>
                      {COUNTRIES.filter(
                        (c) =>
                          c.name.toLowerCase().includes(locationCountrySearch.toLowerCase()) ||
                          c.code.toLowerCase().includes(locationCountrySearch.toLowerCase())
                      ).map((c) => (
                        <DropdownOption
                          key={c.code}
                          selected={basedCountries.includes(c.code)}
                          onClick={() => toggleBasedCountry(c.code)}
                        >
                          <CountryFlag code={c.code} name={c.name} className="size-4 shrink-0 rounded-full" />
                          {c.name}
                        </DropdownOption>
                      ))}
                    </Dropdown>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {visibleCountryCodes.map((code) => {
                    const country = COUNTRIES.find((c) => c.code === code);
                    if (!country) return null;
                    return (
                      <Chip key={code} selected={basedCountries.includes(code)} onClick={() => toggleBasedCountry(code)}>
                        <CountryFlag code={code} name={country.name} className="size-3.5 shrink-0 rounded-full" />
                        {country.name}
                      </Chip>
                    );
                  })}
                </div>
              </Group>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={!!profile.location.openToRelocation}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateProfile((p) => ({
                      ...p,
                      location: { ...p.location, openToRelocation: checked },
                      screeningAnswers: { ...p.screeningAnswers, willing_to_relocate: checked ? 'yes' : 'no' },
                    }));
                  }}
                  className="accent-primary size-4"
                />
                Open to relocation
              </label>
            </Section>

            <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-1">
              <p className="text-muted-foreground text-[12px]">Want to start over? This clears every profile field.</p>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleClearProfile}
                className="text-muted-foreground hover:text-destructive"
              >
                <RotateCcw /> Clear profile
              </Button>
            </div>
          </>
        )}

        {activeTab === 'skills' && (
          <>
            <Section title="Skills" description={`${profile.skills.length} added`}>
              <div className="flex gap-2">
                <Input
                  aria-label="Add a skill"
                  value={skillSearch}
                  onChange={(e) => setSkillSearch(e.target.value)}
                  onKeyDown={onEnter(() => addSkill(skillSearch))}
                  placeholder="Type a skill and press Enter"
                />
                <Button type="button" onClick={() => addSkill(skillSearch)}>
                  Add
                </Button>
              </div>
              {profile.skills.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {profile.skills.map((skill) => (
                    <Tag key={skill} label={skill} onRemove={() => removeSkill(skill)}>
                      {skill}
                    </Tag>
                  ))}
                </div>
              )}
              <Group label="Suggestions">
                <div className="flex flex-wrap gap-1.5">
                  {POPULAR_SKILLS.slice(0, 15)
                    .filter((s) => !profile.skills.includes(s))
                    .map((s) => (
                      <Chip key={s} selected={false} onClick={() => addSkill(s)}>
                        <Plus className="size-3" />
                        {s}
                      </Chip>
                    ))}
                </div>
              </Group>
            </Section>

            <Section title="Avoid" description="Jobs matching these are left out.">
              {exclusionLists.map((list) => (
                <Group key={list.label} label={list.label}>
                  <div className="flex gap-2">
                    <Input
                      aria-label={`${list.label} to avoid`}
                      value={list.search}
                      onChange={(e) => list.setSearch(e.target.value)}
                      onKeyDown={onEnter(() => list.add(list.search))}
                      placeholder={`Add ${list.label.toLowerCase()} to avoid`}
                    />
                    <Button type="button" variant="outline" onClick={() => list.add(list.search)}>
                      Exclude
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {list.values.map((value) => (
                      <Tag key={value} label={value} onRemove={() => list.remove(value)}>
                        {value}
                      </Tag>
                    ))}
                    {list.suggestions
                      .filter((s) => !list.values.includes(s))
                      .map((s) => (
                        <Chip key={s} selected={false} onClick={() => list.add(s)}>
                          <Plus className="size-3" />
                          {s}
                        </Chip>
                      ))}
                  </div>
                </Group>
              ))}
            </Section>
          </>
        )}

        {activeTab === 'experience' && (
          <>
            <Section
              title="Work history"
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setJobForm({ company: '', role: '', location: '', start: '', end: '', achievements: [''] });
                    setEditingJobId(null);
                    setAddingJob(true);
                  }}
                >
                  <Plus /> Add experience
                </Button>
              }
            >
              {addingJob && (
                <div className="well space-y-3 p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Company">
                      <Input value={jobForm.company || ''} onChange={(e) => setJobForm((j) => ({ ...j, company: e.target.value }))} />
                    </Field>
                    <Field label="Job title">
                      <Input value={jobForm.role || ''} onChange={(e) => setJobForm((j) => ({ ...j, role: e.target.value }))} />
                    </Field>
                    <Field label="Location">
                      <Input
                        value={jobForm.location || ''}
                        onChange={(e) => setJobForm((j) => ({ ...j, location: e.target.value }))}
                        placeholder="City or Remote"
                      />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Start">
                        <Input value={jobForm.start || ''} onChange={(e) => setJobForm((j) => ({ ...j, start: e.target.value }))} placeholder="2021" />
                      </Field>
                      <Field label="End">
                        <Input value={jobForm.end || ''} onChange={(e) => setJobForm((j) => ({ ...j, end: e.target.value }))} placeholder="Present" />
                      </Field>
                    </div>
                  </div>
                  <Field label="Key achievement or responsibility">
                    <Input
                      value={jobForm.achievements?.[0] || ''}
                      onChange={(e) =>
                        setJobForm((j) => ({ ...j, achievements: [e.target.value, ...(j.achievements?.slice(1) ?? [])] }))
                      }
                    />
                  </Field>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={closeJobForm}>
                      Cancel
                    </Button>
                    <Button size="sm" onClick={saveJob}>
                      {editingJobId ? 'Update job' : 'Add job'}
                    </Button>
                  </div>
                </div>
              )}

              {profile.workHistory.length === 0 && !addingJob ? (
                <p className="text-muted-foreground text-[13px]">
                  Nothing here yet. Upload your CV or add a job.
                </p>
              ) : (
                <div className="divide-border divide-y">
                  {profile.workHistory.map((job) => (
                    <div key={job.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-foreground text-[13px] font-semibold">{job.role}</h3>
                        <p className="text-muted-foreground text-[12px]">
                          {job.company} · {job.location || 'Remote'} · {job.start} – {job.end || 'Present'}
                        </p>
                        {job.achievements.length > 0 && (
                          <ul className="text-muted-foreground mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] leading-5">
                            {job.achievements.map((achievement, idx) => (
                              <li key={idx}>{achievement}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit ${job.role}`}
                        onClick={() => {
                          setJobForm(job);
                          setEditingJobId(job.id);
                          setAddingJob(true);
                        }}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete ${job.role}`}
                        className="hover:text-destructive"
                        onClick={() =>
                          updateProfile((p) => ({ ...p, workHistory: p.workHistory.filter((j) => j.id !== job.id) }))
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            <Section
              title="Projects"
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setProjectForm({ name: '', link: '', start: '', end: '', description: '' });
                    setEditingProjectId(null);
                    setAddingProject(true);
                  }}
                >
                  <Plus /> Add project
                </Button>
              }
            >
              {addingProject && (
                <div className="well space-y-3 p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Project name">
                      <Input value={projectForm.name || ''} onChange={(e) => setProjectForm((pr) => ({ ...pr, name: e.target.value }))} />
                    </Field>
                    <Field label="Link">
                      <Input
                        value={projectForm.link || ''}
                        onChange={(e) => setProjectForm((pr) => ({ ...pr, link: e.target.value }))}
                        placeholder="GitHub or live URL"
                      />
                    </Field>
                  </div>
                  <Field label="What you built and its impact">
                    <Input value={projectForm.description || ''} onChange={(e) => setProjectForm((pr) => ({ ...pr, description: e.target.value }))} />
                  </Field>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={closeProjectForm}>
                      Cancel
                    </Button>
                    <Button size="sm" onClick={saveProject}>
                      {editingProjectId ? 'Update project' : 'Add project'}
                    </Button>
                  </div>
                </div>
              )}

              {profile.projects.length === 0 && !addingProject ? (
                <p className="text-muted-foreground text-[13px]">Nothing here yet.</p>
              ) : (
                <div className="divide-border divide-y">
                  {profile.projects.map((project) => (
                    <div key={project.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-foreground text-[13px] font-semibold">{project.name}</h3>
                        {project.link && (
                          <a
                            href={project.link.startsWith('http') ? project.link : `https://${project.link}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-primary inline-flex items-center gap-1 text-[12px] break-all hover:underline"
                          >
                            {project.link}
                            <ExternalLink className="size-3" />
                          </a>
                        )}
                        {project.description && (
                          <p className="text-muted-foreground mt-1 text-[12px] leading-5">{project.description}</p>
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit ${project.name}`}
                        onClick={() => {
                          setProjectForm(project);
                          setEditingProjectId(project.id);
                          setAddingProject(true);
                        }}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete ${project.name}`}
                        className="hover:text-destructive"
                        onClick={() =>
                          updateProfile((p) => ({ ...p, projects: p.projects.filter((pr) => pr.id !== project.id) }))
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            <Section title="Education">
              {profile.education.length > 0 && (
                <div className="divide-border divide-y">
                  {profile.education.map((edu, idx) => (
                    <div key={edu.id || idx} className="flex items-center gap-3 py-2 first:pt-0">
                      <div className="min-w-0 flex-1">
                        <p className="text-foreground text-[13px] font-medium">{edu.degree}</p>
                        <p className="text-muted-foreground text-[12px]">
                          {edu.institution} {edu.year ? `· ${edu.year}` : ''}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete ${edu.degree || edu.institution}`}
                        className="hover:text-destructive"
                        onClick={() =>
                          updateProfile((p) => ({ ...p, education: p.education.filter((_, i) => i !== idx) }))
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <div className="well grid items-end gap-3 p-3 sm:grid-cols-[1fr_1fr_auto]">
                <Field label="Degree">
                  <Input value={newEduDegree} onChange={(e) => setNewEduDegree(e.target.value)} />
                </Field>
                <Field label="Institution">
                  <Input value={newEduInstitution} onChange={(e) => setNewEduInstitution(e.target.value)} />
                </Field>
                <div className="flex gap-2">
                  {!newEduYearOnly && (
                    <Field label="Month">
                      <Input type="month" value={newEduMonth} onChange={(e) => setNewEduMonth(e.target.value)} />
                    </Field>
                  )}
                  <Field label="Year" className="w-24">
                    <Input type="number" value={newEduYear} onChange={(e) => setNewEduYear(e.target.value)} placeholder="2022" />
                  </Field>
                </div>
                <label className="flex cursor-pointer items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={newEduYearOnly}
                    onChange={(e) => setNewEduYearOnly(e.target.checked)}
                    className="accent-primary size-4"
                  />
                  I don&apos;t remember the month
                </label>
                <Button size="sm" onClick={addEducation} className="justify-self-end">
                  <Plus /> Add education
                </Button>
              </div>
            </Section>

            <Section title="Languages and certifications">
              <div className="grid gap-4 sm:grid-cols-2">
                <Group label="Languages">
                  <div className="flex gap-2">
                    <Input
                      aria-label="Add a language you speak"
                      value={newLang}
                      onChange={(e) => setNewLang(e.target.value)}
                      onKeyDown={onEnter(addLanguage)}
                      placeholder="e.g. French"
                    />
                    <Button variant="outline" onClick={addLanguage}>
                      Add
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {profile.languages.map((lang) => (
                      <Tag
                        key={lang}
                        label={lang}
                        onRemove={() =>
                          updateProfile((p) => ({ ...p, languages: p.languages.filter((l) => l !== lang) }))
                        }
                      >
                        {lang}
                      </Tag>
                    ))}
                  </div>
                </Group>
                <Group label="Certifications">
                  <div className="flex gap-2">
                    <Input
                      aria-label="Add a certification"
                      value={newCert}
                      onChange={(e) => setNewCert(e.target.value)}
                      onKeyDown={onEnter(addCertification)}
                      placeholder="e.g. AWS Solutions Architect"
                    />
                    <Button variant="outline" onClick={addCertification}>
                      Add
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {profile.certifications.map((cert) => (
                      <Tag
                        key={cert}
                        label={cert}
                        onRemove={() =>
                          updateProfile((p) => ({ ...p, certifications: p.certifications.filter((c) => c !== cert) }))
                        }
                      >
                        {cert}
                      </Tag>
                    ))}
                  </div>
                </Group>
              </div>
            </Section>
          </>
        )}

        {activeTab === 'screening' && (
          <>
            <Section
              title="Work authorization"
              description="Countries where you have legal permission to work (visa, citizenship, or work permit). Used to auto-answer 'Are you authorized to work in…?' on applications."
            >
              <div className="relative">
                <Input
                  aria-label="Add a country you are authorized to work in"
                  value={countrySearch}
                  onChange={(e) => setCountrySearch(e.target.value)}
                  onFocus={() => setShowCountryDropdown(true)}
                  placeholder="Search countries"
                />
                {showCountryDropdown && (
                  <Dropdown onClose={() => setShowCountryDropdown(false)}>
                    {COUNTRIES.filter(
                      (c) =>
                        c.name.toLowerCase().includes(countrySearch.toLowerCase()) ||
                        c.code.toLowerCase().includes(countrySearch.toLowerCase())
                    ).map((c) => (
                      <DropdownOption
                        key={c.code}
                        selected={screeningForReview.authorized_countries.includes(c.code)}
                        onClick={() => toggleCountry(c.code)}
                      >
                        <CountryFlag code={c.code} name={c.name} className="size-4 shrink-0 rounded-full" />
                        {c.name}
                      </DropdownOption>
                    ))}
                  </Dropdown>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  ...screeningForReview.authorized_countries,
                  ...POPULAR_COUNTRY_CODES.filter(
                    (code) => !screeningForReview.authorized_countries.includes(code)
                  ),
                ].map((code) => {
                  const country = COUNTRIES.find((c) => c.code === code);
                  if (!country) return null;
                  return (
                    <Chip
                      key={code}
                      selected={screeningForReview.authorized_countries.includes(code)}
                      onClick={() => toggleCountry(code)}
                    >
                      <CountryFlag code={code} name={country.name} className="size-3.5 shrink-0 rounded-full" />
                      {country.name}
                    </Chip>
                  );
                })}
              </div>
            </Section>

            <Section title="Common questions" description="Answer once; the browser extension fills them in for you.">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {answerSelect(
                  'Authorized to work in the US?',
                  (screeningForReview.country_specific_answers.us_auth ?? '').toLowerCase(),
                  (answer) =>
                    updateEligibilityDraft((draft) => ({
                      ...draft,
                      country_specific_answers: { ...draft.country_specific_answers, us_auth: answer },
                    }))
                )}
                {answerSelect('Need visa sponsorship?', screeningForReview.visa_sponsorship_needed, (answer) =>
                  updateEligibilityDraft((draft) => ({
                    ...draft,
                    visa_sponsorship_needed: answer as ScreeningAnswers['visa_sponsorship_needed'],
                  }))
                )}
                {answerSelect('Willing to relocate?', profile.screeningAnswers.willing_to_relocate, (answer) =>
                  updateScreeningField('willing_to_relocate', answer as ScreeningAnswers['willing_to_relocate'])
                )}
                {answerSelect('18 or older?', screeningForReview.age_18_or_older, (answer) =>
                  updateEligibilityDraft((draft) => ({
                    ...draft,
                    age_18_or_older: answer as ScreeningAnswers['age_18_or_older'],
                  }))
                )}
                <Field label="Notice period (days)">
                  <Input
                    type="number"
                    value={profile.screeningAnswers.notice_period_days}
                    onChange={(e) => updateScreeningField('notice_period_days', e.target.value)}
                    placeholder="30"
                  />
                </Field>
              </div>

              <Group label="Desired salary">
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Amount">
                    <Input
                      type="number"
                      value={profile.screeningAnswers.desired_salary_amount}
                      onChange={(e) => updateScreeningField('desired_salary_amount', e.target.value)}
                      placeholder="120000"
                    />
                  </Field>
                  <Field label="Currency">
                    <Input
                      value={profile.screeningAnswers.desired_salary_currency}
                      onChange={(e) => updateScreeningField('desired_salary_currency', e.target.value.toUpperCase())}
                      placeholder="USD"
                      maxLength={3}
                    />
                  </Field>
                  <Field label="Period">
                    <select
                      value={profile.screeningAnswers.desired_salary_period}
                      onChange={(e) =>
                        updateScreeningField(
                          'desired_salary_period',
                          e.target.value as ScreeningAnswers['desired_salary_period']
                        )
                      }
                      className={selectClass}
                    >
                      <option value="">Not stated</option>
                      <option value="year">Per year</option>
                      <option value="month">Per month</option>
                      <option value="day">Per day</option>
                      <option value="hour">Per hour</option>
                    </select>
                  </Field>
                </div>
              </Group>

              {answerSelect(
                "Accept employers' privacy terms for me?",
                profile.screeningAnswers.privacy_consent,
                (answer) =>
                  updateScreeningField('privacy_consent', answer as ScreeningAnswers['privacy_consent']),
                'Ticks required privacy consent on applications. Never opts you in to marketing, SMS or future-openings lists.'
              )}
            </Section>
          </>
        )}

        {activeTab === 'demographics' && (
          <DemographicPreferencesSection
            onStatusChange={(prefs: DemographicPreferences) =>
              setDemographicsConfigured(prefs.enabled && Object.keys(prefs.answers).length > 0)
            }
          />
        )}

        {activeTab === 'ai' && <AiProviderSettings />}
      </div>

      {showSaveBar && (
        <div className="panel sticky bottom-3 z-10 flex items-center gap-3 px-4 py-3 shadow-lg">
          <span
            className={`size-2 shrink-0 rounded-full ${
              saveStatus === 'saving'
                ? 'animate-pulse bg-amber-500'
                : saveStatus === 'unsaved'
                  ? 'bg-amber-500'
                  : saveStatus === 'error'
                    ? 'bg-destructive'
                    : 'bg-primary'
            }`}
          />
          <span role="status" className="text-muted-foreground min-w-0 flex-1 text-[12px]">
            {saveMessage}
          </span>
          <Button type="button" disabled={saveStatus === 'saving' || isParsingCv} onClick={handleSaveProfile}>
            {saveStatus === 'saving' ? <Loader2 className="animate-spin" /> : <Save />}
            {saveStatus === 'saving' ? 'Saving…' : 'Save Profile'}
          </Button>
        </div>
      )}
    </div>
  );
}
