from django.contrib.auth import user_logged_in
from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework import generics, permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken
from rest_framework_simplejwt.tokens import RefreshToken

from social.models import Notification, notify

from .models import Follow, User
from .serializers import (
    ChangePasswordSerializer,
    LoginSerializer,
    MeSerializer,
    SignupSerializer,
    UserPublicSerializer,
    tokens_for,
)


class SignupView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        serializer = SignupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        return Response({"user": MeSerializer(user).data, **tokens_for(user)}, status=status.HTTP_201_CREATED)


class LoginView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.validated_data["user"]
        user_logged_in.send(sender=user.__class__, request=request, user=user)  # updates last_login
        return Response({"user": MeSerializer(user).data, **tokens_for(user)})


class LogoutView(APIView):
    """Blacklists the refresh token so it can't be used again."""

    def post(self, request):
        token = request.data.get("refresh")
        if not token:
            return Response({"refresh": ["This field is required."]}, status=400)
        try:
            refresh = RefreshToken(token)
        except TokenError as exc:
            return Response({"refresh": [str(exc)]}, status=400)
        if str(refresh.get("user_id")) != str(request.user.pk):
            return Response({"refresh": ["Token belongs to another user."]}, status=400)
        refresh.blacklist()
        return Response(status=status.HTTP_205_RESET_CONTENT)


class MeView(generics.RetrieveUpdateAPIView):
    serializer_class = MeSerializer
    http_method_names = ["get", "patch", "head", "options"]

    def get_object(self):
        return self.request.user


class ChangePasswordView(APIView):
    """Changes the password, logs out every other session (blacklists all refresh tokens), returns new tokens."""

    def post(self, request):
        serializer = ChangePasswordSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        user = request.user
        user.set_password(serializer.validated_data["new_password"])
        user.save(update_fields=["password"])
        for token in OutstandingToken.objects.filter(user=user):
            BlacklistedToken.objects.get_or_create(token=token)
        return Response(tokens_for(user))


# ----- users & follows -----

class UserListView(generics.ListAPIView):
    serializer_class = UserPublicSerializer

    def get_queryset(self):
        qs = User.objects.filter(is_active=True)
        search = self.request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(Q(username__icontains=search) | Q(display_name__icontains=search))
        return qs.order_by("username")


class UserDetailView(generics.RetrieveAPIView):
    serializer_class = UserPublicSerializer
    queryset = User.objects.filter(is_active=True)
    lookup_field = "username"


class FollowView(APIView):
    def post(self, request, username):
        target = get_object_or_404(User, username=username, is_active=True)
        if target == request.user:
            return Response({"detail": "You can't follow yourself."}, status=400)
        _, created = Follow.objects.get_or_create(follower=request.user, following=target)
        if created:
            notify(target, Notification.Kind.FOLLOWED, actor=request.user)
        data = UserPublicSerializer(target, context={"request": request}).data
        return Response(data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def delete(self, request, username):
        target = get_object_or_404(User, username=username)
        Follow.objects.filter(follower=request.user, following=target).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class FollowersView(generics.ListAPIView):
    serializer_class = UserPublicSerializer

    def get_queryset(self):
        user = get_object_or_404(User, username=self.kwargs["username"])
        return User.objects.filter(following_set__following=user, is_active=True).order_by("-following_set__created_at")


class FollowingView(generics.ListAPIView):
    serializer_class = UserPublicSerializer

    def get_queryset(self):
        user = get_object_or_404(User, username=self.kwargs["username"])
        return User.objects.filter(follower_set__follower=user, is_active=True).order_by("-follower_set__created_at")
