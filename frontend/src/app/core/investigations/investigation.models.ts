export interface Investigation {
  _id: string;
  ownerId: string;
  label: string;
  inputType: 'email' | 'username' | 'domain';
  inputValue: string;
  status: string;
  createdAt: string;
  completedAt: string | null;
}

export interface InvestigationListResponse {
  items: Investigation[];
  page: number;
  limit: number;
  total: number;
}

export interface CreateInvestigationRequest {
  label: string;
  inputType: 'email' | 'username' | 'domain';
  inputValue: string;
  consent: true;
}
