package main

import (
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
)

func main() {
	r := gin.Default()
	r.GET("/health", func(c *gin.Context) { c.String(http.StatusOK, "ok") })
	r.POST("/v1/proofs", createProof)

	srv := &http.Server{Addr: ":8080", Handler: r}
	log.Fatal(srv.ListenAndServe())
}

func createProof(c *gin.Context) {
	c.JSON(http.StatusCreated, gin.H{"id": "prf_1"})
}
