"""Langfuse : un client partagé et un callback LangChain par exécution d'agent.

Les identifiants sont lus dans l'environnement (LANGFUSE_PUBLIC_KEY,
LANGFUSE_SECRET_KEY, LANGFUSE_HOST). Sans clés, le tracing est désactivé
et le backend continue de fonctionner.
"""

import os
from contextlib import contextmanager
from typing import Iterator, Optional

from langfuse import get_client, propagate_attributes
from langfuse.langchain import CallbackHandler

ENABLED = bool(os.getenv("LANGFUSE_PUBLIC_KEY") and os.getenv("LANGFUSE_SECRET_KEY"))


class AgentRun:
    """Contexte d'une exécution : callbacks à passer à LangChain + lien de la trace."""

    def __init__(self, callbacks: list, span=None):
        self.callbacks = callbacks
        self._span = span

    def set_output(self, output) -> None:
        if self._span is not None:
            self._span.update(output=output)

    @property
    def trace_id(self) -> Optional[str]:
        return self._span.trace_id if self._span is not None else None

    def score(self, name: str, value: float, comment: Optional[str] = None) -> None:
        """Attach a numeric evaluation score to this run's trace (never fails the run)."""
        if self._span is None:
            return
        try:
            get_client().create_score(name=name, value=float(value), trace_id=self._span.trace_id, comment=comment)
        except Exception:  # noqa: BLE001
            pass

    @property
    def trace_url(self) -> Optional[str]:
        if self._span is None:
            return None
        try:
            # Nécessite un appel à Langfuse (id du projet) : ne jamais faire
            # échouer la requête si Langfuse est injoignable.
            return get_client().get_trace_url(trace_id=self._span.trace_id)
        except Exception:  # noqa: BLE001
            return None


@contextmanager
def agent_run(name: str, input=None, session_id: Optional[str] = None) -> Iterator[AgentRun]:
    """Ouvre une trace Langfuse pour une exécution d'agent.

    Toute chaîne LangChain appelée avec `config={"callbacks": run.callbacks}`
    s'y rattache (appels LLM, outils, requêtes).
    """
    if not ENABLED:
        yield AgentRun(callbacks=[])
        return

    langfuse = get_client()
    with langfuse.start_as_current_observation(as_type="span", name=name, input=input) as span:
        with propagate_attributes(trace_name=name, session_id=session_id, tags=["footstral"]):
            yield AgentRun(callbacks=[CallbackHandler()], span=span)


@contextmanager
def step(name: str, input=None) -> Iterator[dict]:
    """A named span inside the current trace for work that is not an LLM call (SQL, Timestral).

    Put the step's result in the yielded dict under "output"; it is recorded on the span.
    """
    holder: dict = {}
    if not ENABLED:
        yield holder
        return
    with get_client().start_as_current_observation(as_type="span", name=name, input=input) as span:
        try:
            yield holder
        finally:
            span.update(output=holder.get("output"))


def check() -> bool:
    return ENABLED and get_client().auth_check()


def flush() -> None:
    if ENABLED:
        get_client().flush()
