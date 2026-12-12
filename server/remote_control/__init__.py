"""Self-hosted, authenticated remote task control plane."""

from .store import Conflict, RemoteTaskStore

__all__ = ['Conflict', 'RemoteTaskStore']
