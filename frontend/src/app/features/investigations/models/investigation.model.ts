export interface Investigation {
  _id: string;
  title: string;
  description: string;
  status: 'open' | 'in-progress' | 'closed' | 'archived';
  createdBy: InvestigationUser;
  teamMembers: InvestigationUser[];
  createdAt: string;
  updatedAt: string;
  evidenceCount?: number;
}

export interface InvestigationUser {
  _id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: 'investigator' | 'reviewer' | 'admin';
}

export interface CreateInvestigationRequest {
  title: string;
  description: string;
}

export interface UpdateInvestigationRequest {
  title?: string;
  description?: string;
  status?: 'open' | 'in-progress' | 'closed' | 'archived';
}

export interface AddTeamMemberRequest {
  userId: string;
  role: string;
}

export interface InvestigationDetail extends Investigation {
  evidence: EvidenceSummary[];
}

export interface EvidenceSummary {
  _id: string;
  originalFilename: string;
  fileType: string;
  category: string;
  status: string;
  uploadedAt: string;
  uploadedBy: InvestigationUser;
}
