# Go

## Install

```bash
go mod init example.com/app
go get github.com/kodee-systems/shrinkee-go
```

## An upload handler

`net/http` is part of Go, so there is nothing extra to install.

A minimal example: before it is public, require a sign-in or add rate limiting, and limit how many uploads run at once.

```go
package main

import (
	"errors"
	"log"
	"net/http"
	"os"

	shrinkee "github.com/kodee-systems/shrinkee-go"
)

func main() {
	client, err := shrinkee.New(os.Getenv("SHRINKEE_API_KEY"))
	if err != nil {
		log.Fatal(err)
	}

	http.HandleFunc("/upload", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 51<<20) // 50 MiB image plus the form around it
		file, _, err := r.FormFile("image")
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "The image is larger than 50 MiB", http.StatusRequestEntityTooLarge)
			return
		}
		if err != nil {
			http.Error(w, "Send an image in the field 'image'", http.StatusBadRequest)
			return
		}
		defer file.Close()

		result, err := client.Optimize(r.Context(), shrinkee.File{Reader: file}, shrinkee.ProcessOptions{Format: "webp"})
		if err != nil {
			log.Println(err)
			status := http.StatusBadGateway
			var apiErr *shrinkee.APIError
			if errors.As(err, &apiErr) && (apiErr.Status == 413 || apiErr.Status == 422) {
				status = apiErr.Status
			}
			http.Error(w, "The image could not be processed", status)
			return
		}
		w.Header().Set("Content-Type", result.ContentType)
		w.Write(result.Data)
	})

	log.Fatal(http.ListenAndServe(":3000", nil))
}
```

## A thumbnail or another size

`resize` takes a width, a height or both. With one of them the proportions stay:

```go
result, err := client.Resize(ctx, shrinkee.File{Path: "photo.jpg"}, shrinkee.ResizeOptions{
	Width:  shrinkee.Int(400),
	Height: shrinkee.Int(400),
	Format: "webp",
})
if err != nil {
	return err
}
return os.WriteFile("thumb.webp", result.Data, 0o644)
```

## When nothing can be gained

The original comes back and is not charged:

```go
result, err := client.Optimize(ctx, shrinkee.File{Path: "logo.png"}, shrinkee.ProcessOptions{})
if err != nil {
	return err
}
if result.OriginalKept {
	fmt.Println("Already as small as it gets, not billed")
	return nil
}
return os.WriteFile("logo.png", result.Data, 0o644)
```

## Errors

```go
_, err := client.Optimize(ctx, shrinkee.File{Path: "photo.jpg"}, shrinkee.ProcessOptions{Format: "webp"})

var apiErr *shrinkee.APIError
switch {
case err == nil:
	return nil
case errors.As(err, &apiErr) && apiErr.Status == 402:
	log.Println("API billing or a card is needed: https://shrinkee.com/dashboard/billing")
case errors.As(err, &apiErr):
	log.Printf("%d %s: %s (request %s)", apiErr.Status, apiErr.Code, apiErr.Message, apiErr.RequestID)
default:
	return err
}
```
