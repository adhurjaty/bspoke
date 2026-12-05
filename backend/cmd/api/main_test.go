package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

type fakeDB struct{ err error }

func (f fakeDB) Ping(context.Context) error { return f.err }

func TestHealth(t *testing.T) {
	for _, tc := range []struct {
		name string
		db   fakeDB
		want int
	}{
		{"database up", fakeDB{}, http.StatusOK},
		{"database down", fakeDB{errors.New("down")}, http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			routes(tc.db).ServeHTTP(rec, httptest.NewRequest("GET", "/health", nil))
			if rec.Code != tc.want {
				t.Fatalf("status %d, want %d", rec.Code, tc.want)
			}
		})
	}
}
