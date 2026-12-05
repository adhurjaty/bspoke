// Package didweb serves the backend's did:web document, which declares the
// service entry that service-auth tokens and PDS proxying refer to
// (did:web:api.bspoke.social#bspoke_api).
package didweb

import (
	"encoding/json"
	"net/http"
	"strings"
)

// ServiceID is the fragment of our service entry. The audience of every
// service-auth token we accept is "<did>#bspoke_api".
const ServiceID = "bspoke_api"

// ServiceType is the type of our service entry in the DID document.
const ServiceType = "BspokeApi"

// Handler serves GET /.well-known/did.json for the did:web of host, with the
// service endpoint at https://host.
func Handler(host string) http.Handler {
	doc, err := json.Marshal(map[string]any{
		"@context": []string{"https://www.w3.org/ns/did/v1"},
		"id":       DID(host),
		"service": []map[string]string{{
			"id":              "#" + ServiceID,
			"type":            ServiceType,
			"serviceEndpoint": "https://" + host,
		}},
	})
	if err != nil {
		panic(err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(doc)
	})
}

// DID returns the did:web for host (ports are percent-encoded, per the spec).
func DID(host string) string {
	return "did:web:" + strings.ReplaceAll(host, ":", "%3A")
}

// Audience returns the service-auth audience for host.
func Audience(host string) string {
	return DID(host) + "#" + ServiceID
}
