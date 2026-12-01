export interface User {
  id: string;
  email: string;
  role: 'viewer' | 'investigator' | 'analyst' | 'admin' | string;
}

export interface LoginResponse {
  accessToken: string;
  user: User;
}

export interface RefreshResponse {
  accessToken: string;
}
