'use client';

import * as React from 'react';
import {
  FileSignature,
  Upload,
  RefreshCw,
  Loader2,
  Search,
  CheckCircle2,
  Clock,
  AlertCircle,
  XCircle,
  FileText,
  Building,
  Wand2,
  ExternalLink,
  Eye,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { filterAgreements } from '@/lib/submissions/rtr-metadata';
import { PushNotificationToggle } from '@/components/rtr/PushNotificationToggle';
import { toIsoDate } from '@/lib/submissions/rtr-dates';

const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

const OCR_REVIEW_FIELD_LABELS: Record<string, string> = {
  candidate_name: 'Candidate Name',
  company_name: 'End Client / Company',
  job_title: 'Job Title',
  vendor_name: 'Staffing Agency / Vendor',
  vendor_contact_email: 'Vendor Contact Email',
  rtr_date: 'Agreement Date',
  rate: 'Hourly / Contract Rate',
};

interface OcrReviewNotice {
  mode: 'partial' | 'unmatched';
  message: string;
  missingFields: string[];
}

interface RTRItem {
  id: string;
  submission_id?: string | null;
  candidate_id?: string | null;
  candidate_name?: string | null;
  candidate?: {
    id: string;
    full_name: string;
    email?: string;
    phone?: string;
  } | null;
  filename: string;
  mime_type: string;
  document_url?: string | null;
  base64?: string | null;
  rtr_type: 'vendor_rtr' | 'client_rtr' | 'direct_rtr' | 'w2' | 'c2c' | 'full_time';
  rtr_status: 'received' | 'signed' | 'expired' | 'rejected';
  rtr_date: string;
  expiration_date?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  vendor_name?: string | null;
  vendor_contact_name?: string | null;
  vendor_contact_email?: string | null;
  vendor_contact_phone?: string | null;
  hourly_rate?: string | null;
  daily_rate?: string | null;
  monthly_rate?: string | null;
  currency?: string | null;
  representation_clause?: string | null;
  notes?: string | null;
  follow_up_days?: number | null;
  created_at: string;
}

export default function RTRManagementPage() {
  const [agreements, setAgreements] = React.useState<RTRItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<string>('all');

  // Modal states
  const [ocrModalOpen, setOcrModalOpen] = React.useState(false);
  const [detailModalOpen, setDetailModalOpen] = React.useState(false);
  const [selectedDoc, setSelectedDoc] = React.useState<RTRItem | null>(null);

  // OCR state
  const [uploadingOcr, setUploadingOcr] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [ocrFile, setOcrFile] = React.useState<File | null>(null);
  const [extractedData, setExtractedData] = React.useState<Partial<RTRItem>>({});
  const [ocrReviewNotice, setOcrReviewNotice] = React.useState<OcrReviewNotice | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const scan = React.useRef<AbortController | null>(null);

  function closeUpload() {
    scan.current?.abort();
    setUploadingOcr(false);
    setOcrModalOpen(false);
    setOcrReviewNotice(null);
    setOcrFile(null);
    setExtractedData({});
  }

  const documents = React.useMemo(
    () => filterAgreements(agreements, statusFilter, search),
    [agreements, statusFilter, search]
  );
  const pending = React.useRef<AbortController | null>(null);
  const fetchRtrDocuments = React.useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setLoading(true);
    try {
      const res = await fetch('/api/rtr', { cache: 'no-store', signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load RTR documents.');
      if (!signal.aborted) setAgreements(data.documents || []);
    } catch {
      if (!signal.aborted) toast.error('Failed to load RTR documents.');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    const timer = setTimeout(fetchRtrDocuments, 0);
    return () => {
      clearTimeout(timer);
      pending.current?.abort();
      scan.current?.abort();
    };
  }, [fetchRtrDocuments]);

  // Handle OCR File Upload & Extraction
  async function handleOcrUpload(file: File) {
    if (uploadingOcr || saving) return;
    if (file.size > MAX_DOCUMENT_BYTES) {
      toast.error('That document is larger than 4 MB.', {
        description: 'Upload a compressed PDF or a lower resolution scan and try again.',
      });
      return;
    }
    const controller = new AbortController();
    scan.current = controller;
    setOcrFile(file);
    setExtractedData({ filename: file.name, mime_type: file.type });
    setOcrReviewNotice(null);
    setUploadingOcr(true);
    try {
      const formData = new FormData();
      formData.set('file', file);

      const res = await fetch('/api/rtr/ocr', {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      const json = await res.json();
      if (controller.signal.aborted) return;
      const missingFields = Array.isArray(json.missing_fields)
        ? json.missing_fields.filter((item: unknown): item is string => typeof item === 'string')
        : [];

      if (json.extraction_status === 'unmatched' || (res.status === 422 && json.manual_review)) {
        const message =
          json.error ||
          'No verifiable RTR agreement details were detected. Enter the agreement fields manually below.';
        setOcrReviewNotice({
          mode: 'unmatched',
          message,
          missingFields,
        });
        toast.warning('Manual review required', { description: message });
        return;
      }

      if (!res.ok) throw new Error(json.error || 'OCR extraction failed.');

      const ext = json.extracted || {};
      setExtractedData({
        filename: json.filename,
        mime_type: json.mime_type,
        candidate_name: ext.candidate_name || '',
        company_name: ext.company_name || '',
        job_title: ext.job_title || '',
        vendor_name: ext.vendor_name || '',
        vendor_contact_name: ext.vendor_contact_name || '',
        vendor_contact_email: ext.vendor_contact_email || '',
        vendor_contact_phone: ext.vendor_contact_phone || '',
        rtr_type: ext.rtr_type || 'vendor_rtr',
        rtr_status: ext.rtr_status || 'received',
        rtr_date: toIsoDate(ext.rtr_date) || '',
        expiration_date: toIsoDate(ext.expiration_date) || '',
        hourly_rate: ext.hourly_rate || '',
        daily_rate: ext.daily_rate || '',
        currency: ext.currency || 'USD',
        representation_clause: ext.representation_clause || '',
        notes: ext.notes || '',
      });

      if (json.manual_review || json.extraction_status === 'partial') {
        const readableMissing = missingFields
          .map((field: string) => OCR_REVIEW_FIELD_LABELS[field] || field)
          .join(', ');
        const noticeMsg = readableMissing
          ? `Uncertain or missing fields were left blank for manual review: ${readableMissing}.`
          : 'Some agreement fields could not be verified and require manual review.';
        setOcrReviewNotice({
          mode: 'partial',
          message: noticeMsg,
          missingFields,
        });
        toast.warning('Partial extraction — manual review required', {
          description: noticeMsg,
        });
      } else {
        setOcrReviewNotice(null);
        toast.success('Document scanned! Review the extracted fields below.');
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      setOcrReviewNotice({
        mode: 'unmatched',
        message: err instanceof Error ? err.message : 'OCR processing failed.',
        missingFields: [],
      });
    } finally {
      if (scan.current === controller) {
        scan.current = null;
        setUploadingOcr(false);
      }
    }
  }

  // Save Extracted / Form Data
  async function handleSaveRtr(e: React.FormEvent) {
    e.preventDefault();
    if (saving || uploadingOcr) return;
    // Recruiter email is validated only when provided
    const recruiterEmail = (extractedData.vendor_contact_email || '').trim();
    if (recruiterEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(recruiterEmail)) {
      toast.error('Enter a valid vendor recruiter email address.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...extractedData,
        filename: extractedData.filename || (ocrFile ? ocrFile.name : undefined),
        candidate_name: extractedData.candidate_name || undefined,
        rtr_date: toIsoDate(extractedData.rtr_date) || new Date().toISOString().slice(0, 10),
        expiration_date: toIsoDate(extractedData.expiration_date) || null,
        create_submission: true,
      };

      // The document itself is sent as multipart form data so the file is never lost in a
      // base64 encoded JSON body.
      const formData = new FormData();
      formData.append('payload', JSON.stringify(payload));
      if (ocrFile) formData.append('file', ocrFile);

      const res = await fetch('/api/rtr', {
        method: 'POST',
        body: formData,
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to save RTR document.');

      toast.success('RTR record saved successfully!');
      closeUpload();
      void fetchRtrDocuments();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Save error');
    } finally {
      setSaving(false);
    }
  }

  // Open the stored agreement file
  async function openDocument(id: string) {
    try {
      const res = await fetch(`/api/rtr/${encodeURIComponent(id)}/document`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'The agreement file is not available.');
      const url =
        data.url ||
        (data.base64 ? `data:${data.mime_type || 'application/pdf'};base64,${data.base64}` : null);
      if (!url) throw new Error('The agreement file is not available.');
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'The agreement file is not available.');
    }
  }

  // Quick Status Update
  async function updateStatus(id: string, newStatus: RTRItem['rtr_status']) {
    try {
      const res = await fetch(`/api/rtr/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rtr_status: newStatus }),
      });
      if (!res.ok) throw new Error('Status update failed');
      toast.success(`RTR marked as ${newStatus}.`);
      void fetchRtrDocuments();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update status');
    }
  }

  // Delete Record
  async function deleteRtr(id: string) {
    if (!confirm('Are you sure you want to remove this RTR document record?')) return;
    try {
      const res = await fetch(`/api/rtr/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
      toast.success('RTR record removed.');
      void fetchRtrDocuments();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove');
    }
  }

  // Stat metrics
  const totalCount = documents.length;
  const signedCount = documents.filter((d) => d.rtr_status === 'signed').length;
  const receivedCount = documents.filter((d) => d.rtr_status === 'received').length;
  const expiredCount = documents.filter((d) => d.rtr_status === 'expired').length;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 p-6 lg:p-8">
      {/* Header Bar */}
      <div className="flex flex-col justify-between gap-4 pb-1 sm:flex-row sm:items-center">
        <div>
          <div className="text-primary mb-1 flex items-center gap-2 text-[13px] font-medium">
            <span className="bg-primary inline-block h-1.5 w-1.5 rounded-full" />
            Compliance &amp; Representation
          </div>
          <h1 className="text-foreground flex items-center gap-2.5 text-[24px] font-medium tracking-tight">
            <span className="bg-primary/10 text-primary flex h-9 w-9 items-center justify-center rounded-[12px]">
              <FileSignature className="h-5 w-5 stroke-[1.8]" />
            </span>
            My RTR
          </h1>
          <p className="text-muted-foreground mt-1 max-w-2xl text-[13px]">
            Right to Represent exclusivity agreements, terms, and representation tracking with
            automated OCR.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PushNotificationToggle />

          <Button
            variant="outline"
            size="sm"
            className="border-border/80 hover:border-primary/50 h-9 cursor-pointer rounded-[12px] px-3 text-[13px] font-medium transition-colors"
            onClick={() => void fetchRtrDocuments()}
            disabled={loading}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>

          {/* OCR Trigger Button */}
          <Button
            onClick={() => {
              setExtractedData({
                rtr_status: 'received',
                rtr_type: 'w2',
                rtr_date: new Date().toISOString().slice(0, 10),
                currency: 'USD',
              });
              setOcrFile(null);
              setOcrModalOpen(true);
            }}
            className="bg-primary text-primary-foreground hover:bg-primary/90 flex h-9 cursor-pointer items-center gap-1.5 rounded-[12px] px-3.5 text-[13px] font-medium shadow-sm transition-colors"
          >
            <Wand2 className="size-3.5" />
            <span>Upload &amp; OCR Extract</span>
          </Button>
        </div>
      </div>

      {/* Metric Stat Cards */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <div className="border-border/70 bg-card space-y-1 rounded-[12px] border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-[13px] font-medium">
            <span>Total Agreements</span>
            <FileText className="text-muted-foreground/70 size-4" />
          </div>
          <div className="text-foreground text-[24px] font-medium tracking-tight">{totalCount}</div>
          <p className="text-muted-foreground text-[11px]">Active &amp; archived</p>
        </div>

        <div className="border-border/70 bg-card space-y-1 rounded-[12px] border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-[13px] font-medium">
            <span>Signed / Active</span>
            <CheckCircle2 className="size-4 text-primary" />
          </div>
          <div className="text-[24px] font-medium tracking-tight text-primary">{signedCount}</div>
          <p className="text-muted-foreground text-[11px]">Exclusivity confirmed</p>
        </div>

        <div className="border-border/70 bg-card space-y-1 rounded-[12px] border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-[13px] font-medium">
            <span>Pending Review</span>
            <Clock className="size-4 text-amber-700" />
          </div>
          <div className="text-[24px] font-medium tracking-tight text-amber-700">{receivedCount}</div>
          <p className="text-muted-foreground text-[11px]">Awaiting signature</p>
        </div>

        <div className="border-border/70 bg-card space-y-1 rounded-[12px] border p-4">
          <div className="text-muted-foreground flex items-center justify-between text-[13px] font-medium">
            <span>Expired / Rejected</span>
            <AlertCircle className="text-destructive size-4" />
          </div>
          <div className="text-destructive text-[24px] font-medium tracking-tight">{expiredCount}</div>
          <p className="text-muted-foreground text-[11px]">Requires renewal</p>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">
        {/* Status Tabs */}
        <div className="bg-muted/50 border-border/60 flex items-center gap-1 overflow-x-auto rounded-[12px] border p-1 text-[13px]">
          {[
            { id: 'all', label: 'All agreements' },
            { id: 'signed', label: 'Signed' },
            { id: 'received', label: 'Pending' },
            { id: 'expired', label: 'Expired' },
            { id: 'rejected', label: 'Rejected' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`cursor-pointer rounded-[10px] px-3 py-1.5 font-medium whitespace-nowrap transition-colors ${
                statusFilter === tab.id
                  ? 'bg-background text-foreground font-medium'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="relative w-full sm:w-72">
          <Search className="text-muted-foreground absolute top-1/2 left-3 size-3.5 -translate-y-1/2 stroke-[1.5]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search candidate, company, vendor..."
            className="border-border/80 bg-background h-9 rounded-[12px] pl-9 text-[13px]"
          />
        </div>
      </div>

      {/* Table of RTR Documents */}
      <div className="border-border/70 bg-card overflow-hidden rounded-[12px] border">
        {loading ? (
          <div className="text-muted-foreground space-y-2 p-12 text-center text-[13px]">
            <RefreshCw className="text-primary mx-auto size-5 animate-spin" />
            <p>Loading representation agreements...</p>
          </div>
        ) : documents.length === 0 ? (
          <div className="space-y-3 p-12 text-center">
            <div className="bg-muted text-muted-foreground mx-auto flex size-10 items-center justify-center rounded-md border border-border/60">
              <FileSignature className="size-5 stroke-[1.5]" />
            </div>
            <div className="space-y-1">
              <h3 className="text-foreground text-[13px] font-medium">No RTR agreements found</h3>
              <p className="text-muted-foreground mx-auto max-w-sm text-[13px]">
                Upload an RTR agreement image or PDF using OCR extraction to populate this table
                automatically.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOcrModalOpen(true)}
              className="rounded-[12px] text-[13px]"
            >
              <Upload className="mr-1.5 size-3.5 stroke-[1.5]" />
              Upload first RTR
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-muted/40 border-border/60 text-muted-foreground border-b text-[11px] font-medium">
                <tr>
                  <th className="px-4 py-3">Candidate &amp; role</th>
                  <th className="px-4 py-3">Client or company</th>
                  <th className="px-4 py-3">Vendor &amp; recruiter</th>
                  <th className="px-4 py-3">Rate</th>
                  <th className="px-4 py-3">Status &amp; type</th>
                  <th className="px-4 py-3">Dates</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-border/60 divide-y">
                {documents.map((doc) => {
                  const candidateName =
                    doc.candidate_name ||
                    doc.candidate?.full_name ||
                    doc.notes?.match(/candidate:\s*([^,;.]+)/i)?.[1] ||
                    'Independent Candidate';

                  return (
                    <tr key={doc.id} className="hover:bg-muted/20 transition-colors">
                      {/* Candidate & Role */}
                      <td className="px-4 py-3">
                        <div className="text-foreground font-medium">{candidateName}</div>
                        <div className="text-muted-foreground max-w-[200px] truncate text-[11px]">
                          {doc.job_title || 'General Representation'}
                        </div>
                      </td>

                      {/* Client */}
                      <td className="px-4 py-3">
                        <div className="text-foreground font-medium">
                          {doc.company_name || 'Direct Client'}
                        </div>
                        <div className="text-muted-foreground max-w-[150px] truncate font-mono text-[11px]">
                          {doc.filename}
                        </div>
                      </td>

                      {/* Vendor */}
                      <td className="px-4 py-3">
                        <div className="text-foreground font-medium">
                          {doc.vendor_name || 'Direct RTR'}
                        </div>
                        <div className="text-muted-foreground text-[11px] break-all">
                          {doc.vendor_contact_email || (
                            <span className="text-destructive">No recruiter email</span>
                          )}
                        </div>
                      </td>

                      {/* Rate */}
                      <td className="px-4 py-3">
                        {doc.hourly_rate ? (
                          <Badge
                            variant="outline"
                            className="text-primary font-mono text-[11px] font-medium"
                          >
                            ${doc.hourly_rate}/hr
                          </Badge>
                        ) : doc.daily_rate ? (
                          <Badge variant="outline" className="font-mono text-[11px]">
                            ${doc.daily_rate}/day
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground text-[11px]">—</span>
                        )}
                      </td>

                      {/* Status & Type */}
                      <td className="space-y-1 px-4 py-3">
                        <div>
                          {doc.rtr_status === 'signed' ? (
                            <Badge className="gap-1 border-primary/20 bg-primary/15 text-[11px] text-primary">
                              <CheckCircle2 className="size-2.5" /> Signed
                            </Badge>
                          ) : doc.rtr_status === 'expired' ? (
                            <Badge variant="destructive" className="gap-1 text-[11px]">
                              <AlertCircle className="size-2.5" /> Expired
                            </Badge>
                          ) : doc.rtr_status === 'rejected' ? (
                            <Badge
                              variant="secondary"
                              className="text-destructive gap-1 text-[11px]"
                            >
                              <XCircle className="size-2.5" /> Rejected
                            </Badge>
                          ) : (
                            <Badge className="gap-1 border-amber-500/30 bg-amber-500/15 text-[11px] text-amber-700 dark:text-amber-400">
                              <Clock className="size-2.5" /> Received
                            </Badge>
                          )}
                        </div>
                        <div className="text-muted-foreground font-mono text-[11px] uppercase">
                          {({ w2: 'W2', c2c: 'C2C', full_time: 'Full Time', vendor_rtr: 'Vendor RTR', client_rtr: 'Client RTR', direct_rtr: 'Direct RTR' } as Record<string, string>)[doc.rtr_type] || doc.rtr_type.replace('_', ' ')}
                        </div>
                      </td>

                      {/* Dates */}
                      <td className="px-4 py-3 text-[11px]">
                        <div>Signed: {doc.rtr_date}</div>
                        {doc.expiration_date && (
                          <div className="text-muted-foreground text-[11px]">
                            Expires: {doc.expiration_date}
                          </div>
                        )}
                        {doc.follow_up_days && (
                          <div className="text-primary mt-0.5 text-[11px] font-medium">
                            Follow-up: every {doc.follow_up_days}d
                          </div>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => void openDocument(doc.id)}
                            title="Open the agreement file"
                          >
                            <ExternalLink className="text-muted-foreground hover:text-foreground size-3.5" />
                          </Button>

                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => {
                              setSelectedDoc(doc);
                              setDetailModalOpen(true);
                            }}
                            title="Inspect RTR Details"
                          >
                            <Eye className="text-muted-foreground hover:text-foreground size-3.5" />
                          </Button>

                          {doc.rtr_status !== 'signed' && (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="text-primary hover:bg-accent h-6 px-1.5 text-[11px]"
                              onClick={() => void updateStatus(doc.id, 'signed')}
                            >
                              Sign
                            </Button>
                          )}

                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => void deleteRtr(doc.id)}
                            title="Remove RTR"
                            className="text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* OCR Extraction / Upload Modal */}
      <Dialog open={ocrModalOpen} onOpenChange={(open) => { if (!open && !saving) closeUpload(); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <div className="text-primary flex items-center gap-2 text-[13px] font-medium">
              <Wand2 className="size-3.5" />
              AI OCR Ingestion
            </div>
            <DialogTitle className="text-[20px]">New RTR Record</DialogTitle>
            <DialogDescription className="text-[13px]">
              Optionally upload an image (PNG, JPG, WEBP) or PDF to auto-extract agreement details,
              or fill in the fields manually below.
            </DialogDescription>
          </DialogHeader>

          <input
            ref={fileInputRef}
            type="file"
            accept=".png,.jpg,.jpeg,.webp,.pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleOcrUpload(file);
            }}
          />
          <div
            className="border-border/80 bg-muted/20 rounded-xl border-2 border-dashed text-center"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const file = event.dataTransfer.files[0];
              if (file) void handleOcrUpload(file);
            }}
          >
            {uploadingOcr ? (
              <div role="status" className="text-primary space-y-2 px-6 py-7">
                <Loader2 aria-hidden="true" className="mx-auto size-8 animate-spin" />
                <p className="text-sm font-medium">Reading your agreement…</p>
                <progress aria-label="Scanning agreement" className="h-2 w-56 max-w-full accent-current" />
                <p className="text-muted-foreground truncate text-xs">{ocrFile?.name}</p>
              </div>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => fileInputRef.current?.click()}
                className="hover:bg-muted/50 block w-full cursor-pointer space-y-1 rounded-xl px-6 py-7"
              >
                {ocrReviewNotice?.mode === 'unmatched' ? (
                  <AlertCircle className="mx-auto size-6 text-amber-600" />
                ) : ocrFile ? (
                  <FileCheckIcon className="text-primary mx-auto size-6" />
                ) : (
                  <Upload className="text-muted-foreground mx-auto size-6" />
                )}
                <span className="block truncate text-[13px] font-medium">
                  {ocrFile?.name || 'Choose or drop an agreement here'}
                </span>
                <span className="text-muted-foreground block text-xs">
                  {ocrFile ? 'Choose another file' : 'PNG, JPEG, WebP or PDF up to 4 MB'}
                </span>
              </button>
            )}
          </div>

          {/* Extracted Fields Form */}
          <form onSubmit={handleSaveRtr} className="space-y-4 pt-2">
            {ocrReviewNotice && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-[10px] border border-amber-500/40 bg-amber-500/10 p-3 text-[12px] text-amber-900 dark:text-amber-200"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="space-y-1">
                  <div className="font-medium">
                    {ocrReviewNotice.mode === 'unmatched'
                      ? 'Could not fill the form'
                      : 'Review the remaining fields'}
                  </div>
                  <p className="opacity-90">{ocrReviewNotice.message}</p>
                  {ocrReviewNotice.mode === 'unmatched' && ocrFile && (
                    <button type="button" disabled={saving} className="font-medium underline"
                      onClick={() => void handleOcrUpload(ocrFile)}>
                      Retry scan
                    </button>
                  )}
                </div>
              </div>
            )}
            <fieldset disabled={uploadingOcr || saving} className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2 disabled:opacity-60">
              {/* Company / Client */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">End Client / Company Name</Label>
                <Input
                  value={extractedData.company_name || ''}
                  onChange={(e) =>
                    setExtractedData({ ...extractedData, company_name: e.target.value })
                  }
                  placeholder="e.g. Stripe, Salesforce"
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Job Title */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">Job Title / Role</Label>
                <Input
                  value={extractedData.job_title || ''}
                  onChange={(e) =>
                    setExtractedData({ ...extractedData, job_title: e.target.value })
                  }
                  placeholder="e.g. Senior Software Engineer"
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Vendor Name */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">Staffing Agency / Prime Vendor</Label>
                <Input
                  value={extractedData.vendor_name || ''}
                  onChange={(e) =>
                    setExtractedData({ ...extractedData, vendor_name: e.target.value })
                  }
                  placeholder="e.g. TEKsystems, Apex Systems"
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Agreed Rate */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">Hourly Bill Rate ($)</Label>
                <Input
                  value={extractedData.hourly_rate || ''}
                  onChange={(e) =>
                    setExtractedData({ ...extractedData, hourly_rate: e.target.value })
                  }
                  placeholder="e.g. 85.00"
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Recruiter Email */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">
                  Vendor Recruiter Email
                </Label>
                <Input
                  type="email"
                  value={extractedData.vendor_contact_email || ''}
                  onChange={(e) =>
                    setExtractedData({
                      ...extractedData,
                      vendor_contact_email: e.target.value,
                    })
                  }
                  placeholder="recruiter@agency.com"
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Recruiter Phone */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">Vendor Contact Phone</Label>
                <Input
                  value={extractedData.vendor_contact_phone || ''}
                  onChange={(e) =>
                    setExtractedData({
                      ...extractedData,
                      vendor_contact_phone: e.target.value,
                    })
                  }
                  placeholder="(555) 000-0000"
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Agreement Type */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">RTR Type</Label>
                <select
                  value={extractedData.rtr_type || 'w2'}
                  onChange={(e) =>
                    setExtractedData({
                      ...extractedData,
                      rtr_type: e.target.value as RTRItem['rtr_type'],
                    })
                  }
                  className="border-border bg-background h-9 w-full rounded-[10px] border px-3 text-[13px]"
                >
                  <option value="vendor_rtr">Vendor RTR</option>
                  <option value="client_rtr">Client RTR</option>
                  <option value="direct_rtr">Direct RTR</option>
                  <option value="w2">W2</option>
                  <option value="c2c">C2C</option>
                  <option value="full_time">Full Time</option>
                </select>
              </div>

              {/* Agreement Date */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">Agreement Date</Label>
                <Input
                  type="date"
                  value={extractedData.rtr_date || ''}
                  onChange={(e) => setExtractedData({ ...extractedData, rtr_date: e.target.value })}
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Expiration Date */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">Exclusivity Expiration</Label>
                <Input
                  type="date"
                  value={extractedData.expiration_date || ''}
                  onChange={(e) =>
                    setExtractedData({ ...extractedData, expiration_date: e.target.value })
                  }
                  className="h-9 text-[13px]"
                />
              </div>

              {/* Follow-up Reminder */}
              <div className="space-y-1">
                <Label className="text-[13px] font-medium">Follow-up Reminder</Label>
                <select
                  value={extractedData.follow_up_days ?? ''}
                  onChange={(e) =>
                    setExtractedData({
                      ...extractedData,
                      follow_up_days: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="border-border bg-background h-9 w-full rounded-[10px] border px-3 text-[13px]"
                >
                  <option value="">No follow-up</option>
                  <option value="1">Every 1 day</option>
                  <option value="3">Every 3 days</option>
                  <option value="7">Every 7 days</option>
                </select>
                <p className="text-muted-foreground text-[11px]">
                  Get reminded to follow up on this RTR at the chosen interval — by email and
                  browser notification. Use “Enable reminders” above to turn on browser push.
                </p>
              </div>

              {/* Representation Clause Summary */}
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-[13px] font-medium">
                  Representation Clause / Exclusivity Text
                </Label>
                <textarea
                  rows={2}
                  value={extractedData.representation_clause || ''}
                  onChange={(e) =>
                    setExtractedData({
                      ...extractedData,
                      representation_clause: e.target.value,
                    })
                  }
                  placeholder="Verbatim text granting exclusive rights to represent candidate..."
                  className="border-border bg-background w-full rounded-[10px] border p-2 text-[13px]"
                />
              </div>
            </fieldset>

            <div className="border-border/60 flex justify-end gap-2 border-t pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={closeUpload}
                disabled={saving}
                className="text-[13px]"
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving || uploadingOcr} className="text-[13px]">
                {saving ? 'Saving...' : uploadingOcr ? 'Reading Document...' : 'Save RTR Record'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Detail / Inspection Modal */}
      <Dialog open={detailModalOpen} onOpenChange={setDetailModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <div className="text-muted-foreground text-[11px] font-medium">
              Agreement Inspection
            </div>
            <DialogTitle className="text-[17px]">
              {selectedDoc?.candidate?.full_name || 'Candidate'} &mdash;{' '}
              {selectedDoc?.company_name || 'Client'}
            </DialogTitle>
            <DialogDescription className="text-[13px]">
              Review representation terms, agreed bill rates, and agency contacts.
            </DialogDescription>
          </DialogHeader>

          {selectedDoc && (
            <div className="space-y-4 text-[13px]">
              <div className="bg-muted/40 border-border/60 grid grid-cols-2 gap-3 rounded-[10px] border p-3">
                <div>
                  <div className="text-muted-foreground font-mono text-[11px]">
                    Status
                  </div>
                  <div className="text-foreground mt-0.5 font-medium capitalize">
                    {selectedDoc.rtr_status}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground font-mono text-[11px]">
                    RTR Type
                  </div>
                  <div className="text-foreground mt-0.5 font-medium">
                    {({ w2: 'W2', c2c: 'C2C', full_time: 'Full Time', vendor_rtr: 'Vendor RTR', client_rtr: 'Client RTR', direct_rtr: 'Direct RTR' } as Record<string, string>)[selectedDoc.rtr_type] || selectedDoc.rtr_type.replace('_', ' ')}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground font-mono text-[11px]">
                    Agreed Rate
                  </div>
                  <div className="text-primary mt-0.5 font-mono font-medium">
                    {selectedDoc.hourly_rate ? `$${selectedDoc.hourly_rate}/hr` : 'Not specified'}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground font-mono text-[11px]">
                    Agreement Date
                  </div>
                  <div className="text-foreground mt-0.5 font-medium">{selectedDoc.rtr_date}</div>
                </div>
              </div>

              <div className="border-border/60 space-y-2 rounded-[10px] border p-3">
                <div className="text-foreground flex items-center gap-1.5 font-medium">
                  <Building className="text-muted-foreground size-3.5" />
                  Vendor & Recruiter Contact
                </div>
                <div className="text-muted-foreground space-y-1">
                  <div>
                    Vendor:{' '}
                    <span className="text-foreground font-medium">
                      {selectedDoc.vendor_name || 'Direct'}
                    </span>
                  </div>
                  <div>
                    Email:{' '}
                    <span
                      className={
                        selectedDoc.vendor_contact_email ? 'text-foreground' : 'text-destructive'
                      }
                    >
                      {selectedDoc.vendor_contact_email || 'Not recorded'}
                    </span>
                  </div>
                  <div>
                    Phone:{' '}
                    <span
                      className={
                        selectedDoc.vendor_contact_phone
                          ? 'text-foreground'
                          : 'text-muted-foreground'
                      }
                    >
                      {selectedDoc.vendor_contact_phone || 'Not recorded'}
                    </span>
                  </div>
                </div>
              </div>

              {selectedDoc.representation_clause && (
                <div className="border-border/60 bg-muted/20 space-y-1 rounded-[10px] border p-3">
                  <div className="text-foreground font-medium">Exclusivity Clause</div>
                  <p className="text-muted-foreground leading-relaxed">
                    &ldquo;{selectedDoc.representation_clause}&rdquo;
                  </p>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <Button variant="outline" size="sm" onClick={() => setDetailModalOpen(false)}>
                  Close
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FileCheckIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="m9 15 2 2 4-4" />
    </svg>
  );
}
