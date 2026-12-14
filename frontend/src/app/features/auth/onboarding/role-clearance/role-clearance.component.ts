import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { OnboardingStateService } from '../onboarding-state.service';

interface Role {
  id: string;
  code: string;
  title: string;
  description: string;
  icon: string;
  tags: string[];
}

interface Specialization {
  id: string;
  label: string;
  icon: string;
}

@Component({
  selector: 'app-role-clearance',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './role-clearance.component.html',
  styleUrl: './role-clearance.component.scss'
})
export class RoleClearanceComponent {
  selectedRole = signal<string>('investigator');
  selectedSpecializations = signal<Set<string>>(new Set(['cybercrime']));
  selectedRegion = signal<string>('North_America_East (Virginia)');

  readonly roles: Role[] = [
    { id: 'investigator', code: 'INV-01', title: 'Investigator', description: 'Field-oriented data retrieval, forensic imaging, and chain-of-custody management.', icon: 'search', tags: ['FIELD_OP', 'COLLECTION'] },
    { id: 'analyst', code: 'ANL-05', title: 'Senior Analyst', description: 'Complex pattern recognition, malware reverse engineering, and threat intelligence synthesis.', icon: 'analytics', tags: ['CORE_ANALYSIS', 'L3_AUTH'] },
    { id: 'reviewer', code: 'REV-09', title: 'Reviewer', description: 'Compliance auditing, legal verification, and final evidence validation prior to reporting.', icon: 'rule', tags: ['COMPLIANCE', 'AUDIT'] },
    { id: 'admin', code: 'ADM-00', title: 'Administrator', description: 'System architecture, node management, user provisioning, and global policy control.', icon: 'admin_panel_settings', tags: ['SYS_OPS', 'FULL_ACCESS'] }
  ];

  readonly specializations: Specialization[] = [
    { id: 'cybercrime', label: 'Cybercrime', icon: 'security' },
    { id: 'blockchain', label: 'Blockchain', icon: 'currency_bitcoin' },
    { id: 'osint', label: 'OSINT', icon: 'public' },
    { id: 'mobile', label: 'Mobile Forensics', icon: 'devices' },
    { id: 'hardware', label: 'Hardware Triage', icon: 'memory' }
  ];

  readonly regions = [
    'North_America_East (Virginia)',
    'Europe_Central (Frankfurt)',
    'Asia_Pacific_South (Singapore)',
    'South_America_East (São Paulo)'
  ];

  constructor(
    private router: Router,
    private state: OnboardingStateService
  ) {
    const saved = this.state.getRole();
    if (saved) {
      this.selectedRole.set(saved.role);
      this.selectedSpecializations.set(new Set(saved.specializations));
      this.selectedRegion.set(saved.region);
    }
  }

  selectRole(roleId: string): void {
    this.selectedRole.set(roleId);
  }

  toggleSpecialization(specId: string): void {
    this.selectedSpecializations.update(set => {
      const newSet = new Set(set);
      if (newSet.has(specId)) {
        newSet.delete(specId);
      } else {
        newSet.add(specId);
      }
      return newSet;
    });
  }

  selectRegion(region: string): void {
    this.selectedRegion.set(region);
  }

  isRoleSelected(roleId: string): boolean {
    return this.selectedRole() === roleId;
  }

  isSpecSelected(specId: string): boolean {
    return this.selectedSpecializations().has(specId);
  }

  resetDefaults(): void {
    this.selectedRole.set('investigator');
    this.selectedSpecializations.set(new Set(['cybercrime']));
    this.selectedRegion.set(this.regions[0]);
  }

  proceed(): void {
    this.state.setRole({
      role: this.selectedRole(),
      specializations: Array.from(this.selectedSpecializations()),
      region: this.selectedRegion()
    });
    this.router.navigate(['/auth/onboarding/workspace']);
  }
}
