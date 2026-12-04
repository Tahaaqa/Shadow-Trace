import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { InvestigationService } from '../../core/investigations/investigation.service';
import { Investigation } from '../../core/investigations/investigation.models';

@Component({
  selector: 'app-investigation-page',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink],
  template: `
    <section class="card">
      <h1>Investigations</h1>
      <p class="muted">Create and manage your investigations.</p>

      <form [formGroup]="createForm" (ngSubmit)="create()" novalidate class="create-form">
        <div class="row">
          <label>Label
            <input type="text" formControlName="label" />
          </label>
          <label>Type
            <select formControlName="inputType">
              <option value="email">email</option>
              <option value="username">username</option>
              <option value="domain">domain</option>
            </select>
          </label>
          <label>Value
            <input type="text" formControlName="inputValue" />
          </label>
        </div>

        <label class="consent">
          <input type="checkbox" formControlName="consent" />
          <span>I confirm I own this target or am authorized to assess it</span>
        </label>

        <div class="error" *ngIf="errorMessage">{{ errorMessage }}</div>
        <div class="actions">
          <button type="submit" [disabled]="loadingCreate || createForm.invalid || !createForm.controls.consent.value">New investigation</button>
        </div>
      </form>
    </section>

    <section class="card">
      <h2>Your investigations</h2>
      <div class="error" *ngIf="listError">{{ listError }}</div>
      <p class="muted" *ngIf="!loadingList && investigations.length === 0">No investigations found.</p>

      <div class="table-wrap" *ngIf="investigations.length > 0">
        <table>
          <thead>
            <tr>
              <th>Label</th>
              <th>Type</th>
              <th>Status</th>
              <th>Created</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr *ngFor="let inv of investigations">
              <td>{{ inv.label }}</td>
              <td>{{ inv.inputType }}</td>
              <td>{{ inv.status }}</td>
              <td>{{ inv.createdAt | date:'medium' }}</td>
              <td>
                <div class="actions" *ngIf="pendingDeleteId !== inv._id; else confirmDelete">
                  <a [routerLink]="['/graph', inv._id]">Open graph</a>
                  <button type="button" (click)="confirm(inv._id)" [disabled]="loadingDeleteId === inv._id">Delete</button>
                </div>
                <ng-template #confirmDelete>
                  <div class="actions">
                    <button type="button" (click)="remove(inv._id)" [disabled]="loadingDeleteId === inv._id">Confirm delete</button>
                    <button type="button" (click)="cancelConfirm()" [disabled]="loadingDeleteId === inv._id">Cancel</button>
                  </div>
                </ng-template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="actions pager">
        <button type="button" (click)="prevPage()" [disabled]="page <= 1 || loadingList">Previous</button>
        <span class="muted">Page {{ page }} / {{ totalPages }}</span>
        <button type="button" (click)="nextPage()" [disabled]="page >= totalPages || loadingList">Next</button>
      </div>
    </section>
  `,
  styles: [
    `
      .create-form { display:grid; gap:0.75rem; margin-top:1rem; }
      .consent { display:flex; gap:0.5rem; align-items:flex-start; font-weight:500; }
      .consent input { width:auto; margin-top:0.2rem; }
      .table-wrap { overflow-x:auto; }
      .pager { margin-top: 1rem; align-items:center; }
      h2 { margin-top: 0; }
    `,
  ],
})
export class InvestigationPage implements OnInit {
  investigations: Investigation[] = [];
  page = 1;
  limit = 10;
  total = 0;
  loadingList = false;
  loadingCreate = false;
  loadingDeleteId: string | null = null;
  pendingDeleteId: string | null = null;
  errorMessage = '';
  listError = '';

  readonly createForm;

  constructor(
    private readonly fb: FormBuilder,
    private readonly investigationsService: InvestigationService
  ) {
    this.createForm = this.fb.nonNullable.group({
      label: ['', [Validators.required, Validators.maxLength(100)]],
      inputType: ['email' as 'email' | 'username' | 'domain', [Validators.required]],
      inputValue: ['', [Validators.required]],
      consent: [false, [Validators.requiredTrue]],
    });
  }

  ngOnInit(): void {
    this.load();
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.total / this.limit));
  }

  load(): void {
    this.loadingList = true;
    this.listError = '';
    this.investigationsService.list(this.page, this.limit).subscribe({
      next: (res) => {
        this.investigations = res.items;
        this.total = res.total;
        this.page = res.page;
        this.limit = res.limit;
        this.loadingList = false;
      },
      error: (err: unknown) => {
        this.loadingList = false;
        this.listError = this.getErrorMessage(err, 'Failed to load investigations');
      },
    });
  }

  create(): void {
    this.errorMessage = '';
    if (this.createForm.invalid) {
      this.createForm.markAllAsTouched();
      return;
    }
    this.loadingCreate = true;
    const raw = this.createForm.getRawValue();
    this.investigationsService
      .create({
        label: raw.label.trim(),
        inputType: raw.inputType,
        inputValue: raw.inputValue.trim(),
        consent: true,
      })
      .subscribe({
        next: () => {
          this.loadingCreate = false;
          this.createForm.reset({ label: '', inputType: 'email', inputValue: '', consent: false });
          this.page = 1;
          this.load();
        },
        error: (err: unknown) => {
          this.loadingCreate = false;
          this.errorMessage = this.getErrorMessage(err, 'Failed to create investigation');
        },
      });
  }

  confirm(id: string): void {
    this.pendingDeleteId = id;
  }

  cancelConfirm(): void {
    this.pendingDeleteId = null;
  }

  remove(id: string): void {
    this.loadingDeleteId = id;
    this.errorMessage = '';
    this.investigationsService.delete(id).subscribe({
      next: () => {
        this.loadingDeleteId = null;
        this.pendingDeleteId = null;
        if (this.investigations.length === 1 && this.page > 1) {
          this.page -= 1;
        }
        this.load();
      },
      error: (err: unknown) => {
        this.loadingDeleteId = null;
        this.errorMessage = this.getErrorMessage(err, 'Failed to delete investigation');
      },
    });
  }

  prevPage(): void {
    if (this.page > 1) {
      this.page -= 1;
      this.load();
    }
  }

  nextPage(): void {
    if (this.page < this.totalPages) {
      this.page += 1;
      this.load();
    }
  }

  private getErrorMessage(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      const msg = err.error?.message;
      if (typeof msg === 'string' && msg.trim()) return msg;
    }
    return fallback;
  }
}
