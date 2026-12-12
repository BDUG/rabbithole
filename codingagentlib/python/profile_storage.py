"""Portable Agent Profile worktree-backend preference resolution."""

from __future__ import annotations

FORMAT = 'rabbithole-agent-profile/v1'
BACKENDS = frozenset({'inherit', 'local', 'database'})


def profile_worktree_backend(profile=None):
    """Return the validated task-worktree backend preference from a v1 profile."""
    if profile is None:
        return 'inherit'
    if not isinstance(profile, dict) or profile.get('format') != FORMAT:
        raise ValueError('Agent Profile must use rabbithole-agent-profile/v1.')
    if 'worktreeManagement' not in profile:
        return 'inherit'
    management = profile['worktreeManagement']
    if (not isinstance(management, dict)
            or any(key != 'backend' for key in management)):
        raise ValueError('Agent Profile worktree management settings are invalid.')
    backend = management.get('backend', 'inherit')
    if not isinstance(backend, str) or backend not in BACKENDS:
        raise ValueError('Agent Profile worktree backend must be inherit, local or database.')
    return backend


def select_profile_session_store(profile=None, *, stores=None, inherited_store=None):
    """Resolve a profile preference against host-supplied session-store adapters.

    Profiles contain a preference only. Database URLs, credentials and adapter
    implementations remain host-owned. ``inherit`` leaves the SDK's existing
    session store selection in place.
    """
    backend = profile_worktree_backend(profile)
    if backend == 'inherit':
        return backend, inherited_store
    store = (stores or {}).get(backend)
    if store is None or any(not callable(getattr(store, name, None)) for name in ('acquire', 'release', 'load', 'save')):
        raise ValueError(f'Agent Profile selects the {backend} worktree backend, but this host has no configured {backend} session store.')
    return backend, store
