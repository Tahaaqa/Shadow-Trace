import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { AuthService } from './auth.service';
import { authInterceptor } from './auth.interceptor';
import { environment } from '../../../environments/environment';

describe('authInterceptor', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let auth: AuthService;
  let routerSpy: jasmine.SpyObj<Router>;

  beforeEach(() => {
    routerSpy = jasmine.createSpyObj<Router>('Router', ['navigate']);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr(), withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: Router, useValue: routerSpy },
      ],
    });

    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    (auth as any).accessToken.set('old-token');
    (auth as any).user.set({ id: '1', email: 'a@example.com', role: 'investigator' });
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('3 simultaneous 401s cause exactly ONE refresh call, and all 3 retry once with new token', () => {
    const responses: string[] = [];
    http.get<string>(`${environment.apiUrl}/investigations/1`).subscribe((r) => responses.push(r));
    http.get<string>(`${environment.apiUrl}/investigations/2`).subscribe((r) => responses.push(r));
    http.get<string>(`${environment.apiUrl}/investigations/3`).subscribe((r) => responses.push(r));

    const initial = httpMock.match((r) => r.url.startsWith(`${environment.apiUrl}/investigations/`));
    expect(initial.length).toBe(3);
    initial.forEach((req) => req.flush({ message: 'Unauthorized' }, { status: 401, statusText: 'Unauthorized' }));

    const refreshReqs = httpMock.match(`${environment.apiUrl}/auth/refresh`);
    expect(refreshReqs.length).toBe(1);
    refreshReqs[0].flush({ accessToken: 'new-token' });

    const retried = httpMock.match((r) => r.url.startsWith(`${environment.apiUrl}/investigations/`));
    expect(retried.length).toBe(3);
    retried.forEach((req) => {
      expect(req.request.headers.get('Authorization')).toBe('Bearer new-token');
      req.flush('ok');
    });

    expect(responses).toEqual(['ok', 'ok', 'ok']);
  });

  it('when refresh fails, auth state is cleared and navigation to /auth happens', () => {
    http.get(`${environment.apiUrl}/investigations`).subscribe({ error: () => undefined });

    const initial = httpMock.expectOne(`${environment.apiUrl}/investigations`);
    initial.flush({ message: 'Unauthorized' }, { status: 401, statusText: 'Unauthorized' });

    const refresh = httpMock.expectOne(`${environment.apiUrl}/auth/refresh`);
    refresh.flush({ message: 'Unauthorized' }, { status: 401, statusText: 'Unauthorized' });

    expect(auth.getAccessToken()).toBeNull();
    expect(auth.currentUser()).toBeNull();
    expect(routerSpy.navigate).toHaveBeenCalledWith(['/auth']);
  });
});
