"""Agent LangChain minimal. Point de départ à remplacer par le vrai agent
(outils ClickHouse, prévisions Timestral via SQL, prescription Mistral Large)."""

import os

from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_mistralai import ChatMistralAI

SYSTEM_PROMPT = (
    "Tu es l'agent de Footstral. À partir des prévisions disponibles, tu "
    "proposes des actions concrètes et chiffrées. Réponds en français, brièvement."
)

_llm = ChatMistralAI(
    model=os.getenv("MISTRAL_MODEL", "mistral-large-latest"),
    temperature=0.2,
)

prompt = ChatPromptTemplate.from_messages(
    [("system", SYSTEM_PROMPT), ("human", "{question}")]
)

chain = prompt | _llm | StrOutputParser()
