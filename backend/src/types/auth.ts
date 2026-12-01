export interface AuthUser {
  id: string;
  role: string;
  sessionId: string;
}

export interface AccessTokenClaims {
  sub: string;
  role: string;
  sessionId: string;
  iss: "shadowtrace-api";
  aud: "shadowtrace-web";
  iat?: number;
  exp?: number;
}

export interface RefreshTokenClaims {
  sub: string;
  sid: string;
  jti: string;
  iat?: number;
  exp?: number;
}
