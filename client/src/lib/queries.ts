import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type {
  AnswerTextInput,
  AssessmentInput,
  AssessmentListResponse,
  AssessmentResponse,
  AuditListResponse,
  BulkApproveInput,
  BulkApproveResponse,
  DashboardResponse,
  DecisionInput,
  EvaluationResponse,
  HealthResponse,
  InsightsResponse,
  ProgressResponse,
  ResultsResponse,
  ReviewQueueResponse,
  Submission,
  SubmissionDetailResponse,
  SubmissionListResponse,
  StudentDetailResponse,
  StudentListResponse,
  StudentUpdate,
  SubmissionUpdate,
  UploadFields,
  UploadResponse,
} from '@gradewise/shared';
import { api, uploadSubmissions } from './api';

export const qk = {
  health: ['health'] as const,
  dashboard: ['dashboard'] as const,
  assessments: ['assessments'] as const,
  /** Prefix for everything belonging to one assessment. */
  assessment: (id: string) => ['assessment', id] as const,
  assessmentDetail: (id: string) => ['assessment', id, 'detail'] as const,
  progress: (id: string) => ['assessment', id, 'progress'] as const,
  submissions: (id: string) => ['assessment', id, 'submissions'] as const,
  queue: (id: string) => ['assessment', id, 'queue'] as const,
  results: (id: string) => ['assessment', id, 'results'] as const,
  insights: (id: string) => ['assessment', id, 'insights'] as const,
  audit: (id: string) => ['assessment', id, 'audit'] as const,
  globalQueue: ['review-queue'] as const,
  submission: (id: string) => ['submission', id] as const,
  history: (evaluationId: string) => ['evaluation', evaluationId, 'history'] as const,
  students: ['students'] as const,
  student: (key: string) => ['students', key] as const,
};

/** Refresh everything that can change when marks, papers or rubrics change. */
function refreshAfterChange(qc: QueryClient, assessmentId?: string): Promise<unknown> {
  const jobs: Promise<unknown>[] = [
    qc.invalidateQueries({ queryKey: qk.assessments }),
    qc.invalidateQueries({ queryKey: qk.dashboard }),
    qc.invalidateQueries({ queryKey: qk.globalQueue }),
    qc.invalidateQueries({ queryKey: qk.students }),
  ];
  if (assessmentId) jobs.push(qc.invalidateQueries({ queryKey: qk.assessment(assessmentId) }));
  return Promise.all(jobs);
}

// ---------- Queries ----------

export const useHealth = () =>
  useQuery({
    queryKey: qk.health,
    queryFn: () => api.get<HealthResponse>('/health'),
    staleTime: 60_000,
    retry: false,
  });

export const useDashboard = () =>
  useQuery({ queryKey: qk.dashboard, queryFn: () => api.get<DashboardResponse>('/dashboard') });

export const useStudents = () =>
  useQuery({ queryKey: qk.students, queryFn: () => api.get<StudentListResponse>('/students') });

export const useStudent = (key: string | undefined) =>
  useQuery({
    queryKey: qk.student(key ?? ''),
    queryFn: () => api.get<StudentDetailResponse>(`/students/${encodeURIComponent(key ?? '')}`),
    enabled: !!key,
  });

export const useAssessments = () =>
  useQuery({ queryKey: qk.assessments, queryFn: () => api.get<AssessmentListResponse>('/assessments') });

export const useAssessment = (id: string | undefined) =>
  useQuery({
    queryKey: qk.assessmentDetail(id ?? ''),
    queryFn: () => api.get<AssessmentResponse>(`/assessments/${id}`),
    enabled: !!id,
  });

export const useProgress = (id: string) =>
  useQuery({
    queryKey: qk.progress(id),
    queryFn: () => api.get<ProgressResponse>(`/assessments/${id}/progress`),
    refetchInterval: (q) => (q.state.data?.active ? 2000 : false),
  });

export const useSubmissions = (id: string, poll: boolean) =>
  useQuery({
    queryKey: qk.submissions(id),
    queryFn: () => api.get<SubmissionListResponse>(`/assessments/${id}/submissions`),
    refetchInterval: poll ? 2000 : false,
  });

export type QueueStatus = 'pending' | 'decided' | 'all';

export const useReviewQueue = (id: string, status: QueueStatus = 'pending') =>
  useQuery({
    queryKey: [...qk.queue(id), status],
    queryFn: () => api.get<ReviewQueueResponse>(`/assessments/${id}/review-queue`, { status }),
  });

export const useGlobalReviewQueue = () =>
  useQuery({
    queryKey: qk.globalQueue,
    queryFn: () => api.get<ReviewQueueResponse>('/review-queue'),
    refetchInterval: 30_000,
  });

export const useResults = (id: string) =>
  useQuery({
    queryKey: qk.results(id),
    queryFn: () => api.get<ResultsResponse>(`/assessments/${id}/results`),
  });

export const useInsights = (id: string) =>
  useQuery({
    queryKey: qk.insights(id),
    queryFn: () => api.get<InsightsResponse>(`/assessments/${id}/insights`),
  });

export const useAudit = (id: string, limit = 100) =>
  useQuery({
    queryKey: [...qk.audit(id), limit],
    queryFn: () => api.get<AuditListResponse>(`/assessments/${id}/audit`, { limit }),
  });

export const useSubmission = (id: string | undefined) =>
  useQuery({
    queryKey: qk.submission(id ?? ''),
    queryFn: () => api.get<SubmissionDetailResponse>(`/submissions/${id}`),
    enabled: !!id,
  });

export const useEvaluationHistory = (evaluationId: string, enabled: boolean) =>
  useQuery({
    queryKey: qk.history(evaluationId),
    queryFn: () => api.get<AuditListResponse>(`/evaluations/${evaluationId}/history`),
    enabled,
  });

// ---------- Mutations ----------

export function useCreateAssessment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AssessmentInput) => api.post<AssessmentResponse>('/assessments', input),
    onSuccess: () => refreshAfterChange(qc),
  });
}

export function useUpdateAssessment(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AssessmentInput) => api.put<AssessmentResponse>(`/assessments/${id}`, input),
    onSuccess: () => refreshAfterChange(qc, id),
  });
}

export function useDeleteAssessment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/assessments/${id}`),
    onSuccess: (_d, id) => {
      qc.removeQueries({ queryKey: qk.assessment(id) });
      return refreshAfterChange(qc);
    },
  });
}

export function useDuplicateAssessment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<AssessmentResponse>(`/assessments/${id}/duplicate`),
    onSuccess: () => refreshAfterChange(qc),
  });
}

export interface UploadVars {
  files: File[];
  fields: Partial<UploadFields>;
  onProgress?: (fraction: number) => void;
}

export function useUploadSubmissions(assessmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ files, fields, onProgress }: UploadVars): Promise<UploadResponse> =>
      uploadSubmissions(assessmentId, files, fields, onProgress).promise,
    onSuccess: () => refreshAfterChange(qc, assessmentId),
  });
}

export function useUpdateSubmission() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, update }: { id: string; assessmentId: string; update: SubmissionUpdate }) =>
      api.patch<{ submission: Submission }>(`/submissions/${id}`, update),
    onSuccess: (_d, v) => {
      void qc.invalidateQueries({ queryKey: qk.submission(v.id) });
      return refreshAfterChange(qc, v.assessmentId);
    },
  });
}

export function useDeleteSubmission() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; assessmentId: string }) => api.delete(`/submissions/${id}`),
    onSuccess: (_d, v) => {
      qc.removeQueries({ queryKey: qk.submission(v.id) });
      return refreshAfterChange(qc, v.assessmentId);
    },
  });
}

export function useReprocessSubmission() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; assessmentId: string }) =>
      api.post<{ submission: Submission }>(`/submissions/${id}/reprocess`),
    onSuccess: (_d, v) => {
      void qc.invalidateQueries({ queryKey: qk.submission(v.id) });
      return refreshAfterChange(qc, v.assessmentId);
    },
  });
}

export function useBulkApprove(assessmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BulkApproveInput) =>
      api.post<BulkApproveResponse>(`/assessments/${assessmentId}/evaluations/bulk-approve`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['submission'] });
      return refreshAfterChange(qc, assessmentId);
    },
  });
}

/** Put the server's fresh evaluation + submission into the cached paper so the UI updates instantly. */
function applyEvaluationResponse(qc: QueryClient, res: EvaluationResponse): void {
  qc.setQueryData<SubmissionDetailResponse>(qk.submission(res.submission.id), (old) =>
    old
      ? {
          ...old,
          submission: res.submission,
          evaluations: old.evaluations.map((e) => (e.id === res.evaluation.id ? res.evaluation : e)),
        }
      : old,
  );
}

export function useDecideEvaluation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: DecisionInput }) =>
      api.post<EvaluationResponse>(`/evaluations/${id}/decision`, input),
    onSuccess: (res) => {
      applyEvaluationResponse(qc, res);
      void qc.invalidateQueries({ queryKey: qk.history(res.evaluation.id) });
      return refreshAfterChange(qc, res.evaluation.assessmentId);
    },
  });
}

/** The teacher types or corrects an answer's text; the server re-grades that one question. */
export function useCorrectAnswerText() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: AnswerTextInput }) =>
      api.put<EvaluationResponse>(`/evaluations/${id}/answer-text`, input),
    onSuccess: (res) => {
      applyEvaluationResponse(qc, res);
      // The stored reading of the paper changed too.
      void qc.invalidateQueries({ queryKey: qk.submission(res.submission.id) });
      void qc.invalidateQueries({ queryKey: qk.history(res.evaluation.id) });
      return refreshAfterChange(qc, res.evaluation.assessmentId);
    },
  });
}

export function useReopenEvaluation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<EvaluationResponse>(`/evaluations/${id}/reopen`),
    onSuccess: (res) => {
      applyEvaluationResponse(qc, res);
      void qc.invalidateQueries({ queryKey: qk.history(res.evaluation.id) });
      return refreshAfterChange(qc, res.evaluation.assessmentId);
    },
  });
}

/** The teacher's own record keeping for a student (class and notes). */
export function useUpdateStudent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, input }: { key: string; input: StudentUpdate }) =>
      api.put<StudentDetailResponse>(`/students/${encodeURIComponent(key)}`, input),
    onSuccess: (res) => {
      qc.setQueryData(qk.student(res.student.key), res);
      return qc.invalidateQueries({ queryKey: qk.students, exact: true });
    },
  });
}
