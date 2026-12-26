import { Component, ChangeDetectionStrategy } from '@angular/core';

import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthService } from '../../core/auth/auth.service';
import { homeForRole } from '../../core/auth/role.guard';

@Component({
  selector: 'app-auth-page',
  standalone: true,
  imports: [ReactiveFormsModule],
  template: `
    <section class="card auth pinned">
      <span class="stamp edu" aria-hidden="true">Educational use</span>
      <span class="eyebrow">Case file · ShadowTrace</span>
      <h1>{{ mode === 'login' ? 'Login' : 'Register' }}</h1>
      <p class="muted">Use your account to access ShadowTrace.</p>
    
      <div class="actions mode">
        <button type="button" (click)="setMode('login')" [disabled]="loading">Login</button>
        <button type="button" (click)="setMode('register')" [disabled]="loading">Register</button>
      </div>
    
      <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <label>Email
          <input type="email" formControlName="email" autocomplete="email" />
        </label>
        @if (form.controls.email.touched && form.controls.email.invalid) {
          <div class="error">A valid email is required.</div>
        }
    
        <label>Password
          <input type="password" formControlName="password" [autocomplete]="mode === 'login' ? 'current-password' : 'new-password'" />
        </label>
        @if (form.controls.password.touched && form.controls.password.hasError('required')) {
          <div class="error">Password is required.</div>
        }
        @if (mode === 'register' && form.controls.password.touched && form.controls.password.hasError('minlength')) {
          <div class="error">Password must be at least 12 characters.</div>
        }
    
        @if (errorMessage) {
          <div class="error">{{ errorMessage }}</div>
        }
    
        <button type="submit" [disabled]="loading || form.invalid">{{ loading ? 'Please wait...' : (mode === 'login' ? 'Login' : 'Register') }}</button>
      </form>
    </section>
    `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .auth { max-width: 520px; margin: 3rem auto; padding: var(--sp-6) var(--sp-5) var(--sp-5); border-left: 5px solid var(--thread); transform: rotate(-0.4deg); }
      .auth h1 { margin-top: var(--sp-1); }
      .edu { position: absolute; top: var(--sp-4); right: var(--sp-4); color: var(--primary); transform: rotate(6deg); }
      form { display: grid; gap: 0.75rem; }
      label { display: grid; gap: 0.35rem; font-weight: 600; }
      .mode { margin-bottom: 1rem; }
      @media (prefers-reduced-motion: reduce) { .auth { transform: none; } }
    `,
  ],
})
export class AuthPage {
  mode: 'login' | 'register' = 'login';
  loading = false;
  errorMessage = '';

  readonly form;

  constructor(
    private readonly fb: FormBuilder,
    private readonly auth: AuthService,
    private readonly router: Router
  ) {
    this.form = this.fb.nonNullable.group({
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required]],
    });
  }

  setMode(mode: 'login' | 'register'): void {
    this.mode = mode;
    this.errorMessage = '';
    const password = this.form.controls.password;
    password.setValidators(mode === 'register' ? [Validators.required, Validators.minLength(12)] : [Validators.required]);
    password.updateValueAndValidity();
  }

  submit(): void {
    this.errorMessage = '';
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.loading = true;
    const { email, password } = this.form.getRawValue();

    if (this.mode === 'login') {
      this.auth.login(email, password).subscribe({
        next: (user) => {
          this.loading = false;
          void this.router.navigate([homeForRole(user?.role)]);
        },
        error: () => {
          this.loading = false;
          this.errorMessage = 'Invalid credentials';
        },
      });
      return;
    }

    this.auth.register(email, password).subscribe({
      next: () => {
        this.auth.login(email, password).subscribe({
          next: (user) => {
            this.loading = false;
            void this.router.navigate([homeForRole(user?.role)]);
          },
          error: () => {
            this.loading = false;
            this.errorMessage = 'Registration succeeded, but login failed. Please try logging in.';
          },
        });
      },
      error: (err: unknown) => {
        this.loading = false;
        if (err instanceof HttpErrorResponse) {
          const msg = err.error?.message;
          this.errorMessage = typeof msg === 'string' ? msg : 'Registration failed';
        } else {
          this.errorMessage = 'Registration failed';
        }
      },
    });
  }
}
