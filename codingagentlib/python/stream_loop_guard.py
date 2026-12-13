"""Bounded repeated-token-cycle detector for incremental model text streams."""
from collections import deque

FORMAT='codingagentlib/stream-loop-guard/v1'
MAX_TOKENS=96
MAX_TOKEN_CHARS=256

class StreamLoopGuard:
    def __init__(self):
        self.tokens=deque(maxlen=MAX_TOKENS)
        self.pending=[]
        self.finding=None

    def push(self,chunk):
        if not isinstance(chunk,str):raise TypeError('Stream chunks must be text.')
        if self.finding:return self.finding
        for char in chunk:
            code=ord(char)
            if 65<=code<=90 or 97<=code<=122 or 48<=code<=57 or char=='_':
                if len(self.pending)<MAX_TOKEN_CHARS:self.pending.append(char.lower())
            else:self._flush()
        return self.finding

    def finish(self):
        if not self.finding:self._flush()
        return self.finding

    def _flush(self):
        if not self.pending:return
        token=''.join(self.pending);self.pending.clear();self.tokens.append(token)
        values=list(self.tokens);count=len(values)
        for period in range(1,min(24,count//3)+1):
            repetitions=12 if period<=2 else 4 if period==3 else 3
            if period*repetitions>count:continue
            pattern=values[-period:]
            if all(values[-(repeat+1)*period:-(repeat)*period]==pattern for repeat in range(1,repetitions)):
                self.finding={'format':FORMAT,'periodTokens':period,'repetitions':repetitions,'pattern':pattern}
                return

class StreamLoopDetected(ValueError):
    def __init__(self,finding):
        super().__init__('Repeated content loop detected in streamed model response.')
        self.code='stream_loop_detected'
        self.finding=finding
