import type {SessionStore} from './core';

export type PeerMessage = {
  id: string; senderSessionId: string; recipientSessionId: string; sentAt: string;
  text: string; replyTo?: string; trust: 'untrusted';
};
export type PeerSendStatus = 'sent' | 'pending' | 'uncertain' | 'rejected';
export type PeerAckStatus = 'acknowledged' | 'already_acknowledged' | 'not_found';
export type PeerSessionTarget = {sessionId: string; status: 'paused'; goal: string; trust: 'untrusted'};
export const MAX_SESSION_MESSAGES:number;
export interface PeerMailbox {
  readonly format: 'codingagentlib/peer-mailbox/v1';
  listTargetsPage(input?: {cursor?: string | null; limit?: number}, options?: {signal?: AbortSignal}): Promise<{format: string; sessions: PeerSessionTarget[]; nextCursor: string | null; done: boolean; note: string}>;
  sendMessage(input: {recipientSessionId: string; text: string; replyTo?: string; idempotencyKey?: string}, options?: {signal?: AbortSignal}): Promise<{format: string; status: PeerSendStatus; messageId: string | null; idempotencyKey: string | null; note: string}>;
  receiveMessages(input?: {cursor?: string | null; limit?: number}, options?: {signal?: AbortSignal}): Promise<{format: string; messages: PeerMessage[]; nextCursor: string | null; done: boolean; note: string}>;
  acknowledge(messageId: string, options?: {signal?: AbortSignal}): Promise<{format: string; status: PeerAckStatus; messageId: string; note: string}>;
}
export function createPeerMailbox(options: {
  sessionId: string;
  send(request: {format: string; senderSessionId: string; recipientSessionId: string; text: string; replyTo?: string; idempotencyKey?: string}, options?: {signal?: AbortSignal}): unknown | Promise<unknown>;
  receive(request: {format: string; recipientSessionId: string; cursor: string | null; limit: number}, options?: {signal?: AbortSignal}): unknown | Promise<unknown>;
  acknowledge(request: {format: string; recipientSessionId: string; messageId: string}, options?: {signal?: AbortSignal}): unknown | Promise<unknown>;
  listTargets?(request: {format: string; senderSessionId: string; cursor: string | null; limit: number}, options?: {signal?: AbortSignal}): unknown | Promise<unknown>;
}): PeerMailbox;
export function createSessionPeerMailbox(options:{sessionId:string;tenant?:string;sessionStore:SessionStore;authorize(request:{operation:'send'|'receive'|'acknowledge';senderSessionId:string;recipientSessionId:string;tenant:string;messageId?:string},options?:{signal?:AbortSignal}):boolean|Promise<boolean>}):PeerMailbox;
