package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

func putMembers(ctx context.Context, tok, space, did string, read, write bool) error {
	return xrpc(ctx, "POST", "com.atproto.memberspace.putMembers", tok, map[string]any{
		"space": space, "members": []map[string]any{{"did": did, "read": read, "write": write}},
	}, nil)
}

// session returns an access token for s1a or s1b, reusing it for 30 minutes
// (the PDS rate-limits createSession per account).
var sessions = struct {
	sync.Mutex
	m map[string]cached
}{m: map[string]cached{}}

type cached struct {
	tok string
	at  time.Time
}

func session(ctx context.Context, who string) string {
	sessions.Lock()
	defer sessions.Unlock()
	if c, ok := sessions.m[who]; ok && time.Since(c.at) < 30*time.Minute {
		return c.tok
	}
	var out struct{ AccessJwt string }
	must(xrpc(ctx, "POST", "com.atproto.server.createSession", "", map[string]string{"identifier": acct(who, "HANDLE"), "password": acct(who, "PASSWORD")}, &out))
	sessions.m[who] = cached{out.AccessJwt, time.Now()}
	return out.AccessJwt
}

func xrpc(ctx context.Context, method, path, token string, in, out any) error {
	var body bytes.Buffer
	if in != nil {
		if err := json.NewEncoder(&body).Encode(in); err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, pdsURL+"/xrpc/"+path, &body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		var e struct{ Error, Message string }
		_ = json.NewDecoder(resp.Body).Decode(&e)
		return fmt.Errorf("%s: %d %s %s", strings.SplitN(path, "?", 2)[0], resp.StatusCode, e.Error, e.Message)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func loadEnv(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if k, v, ok := strings.Cut(strings.TrimSpace(sc.Text()), "="); ok {
			out[k] = v
		}
	}
	return out, sc.Err()
}
