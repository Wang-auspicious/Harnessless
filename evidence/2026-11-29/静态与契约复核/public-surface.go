package contract

import (
	"io"
	v "vaultstream"
	"vaultstream/agessh"
	"vaultstream/armor"
)

var (
	_ func(io.Writer, ...v.Recipient) (io.WriteCloser, error) = v.Encrypt
	_ func(io.Reader, ...v.Identity) (io.Reader, error)       = v.Decrypt
	_ func() (*v.X25519Identity, error)                       = v.GenerateX25519Identity
	_ func(string) (*v.X25519Identity, error)                 = v.ParseX25519Identity
	_ func(string) (*v.X25519Recipient, error)                = v.ParseX25519Recipient
	_ func(io.Writer) io.WriteCloser                          = armor.NewWriter
	_ func(io.Reader) io.Reader                               = armor.NewReader
	_ func(string) (v.Recipient, error)                       = agessh.ParseRecipient
	_ func([]byte) (v.Identity, error)                        = agessh.ParseIdentity
	_ func(v.Recipient, []byte) ([]*v.Stanza, error)          = v.Recipient.Wrap
	_ func(v.Identity, []*v.Stanza) ([]byte, error)           = v.Identity.Unwrap
	_ func(*v.X25519Identity) string                          = (*v.X25519Identity).String
	_ func(*v.X25519Recipient) string                         = (*v.X25519Recipient).String
	_ func(*v.X25519Identity) *v.X25519Recipient              = (*v.X25519Identity).Recipient
	_                                                         = v.Stanza{Type: "example", Args: []string{}, Body: []byte{}}
)
