from django.contrib.auth import password_validation
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers
from rest_framework_simplejwt.tokens import RefreshToken

from .models import Follow, User


def tokens_for(user):
    refresh = RefreshToken.for_user(user)
    return {"refresh": str(refresh), "access": str(refresh.access_token)}


class UserMiniSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ("id", "username", "display_name", "avatar_url")


class UserPublicSerializer(serializers.ModelSerializer):
    followers_count = serializers.SerializerMethodField()
    following_count = serializers.SerializerMethodField()
    is_following = serializers.SerializerMethodField()
    follows_you = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = (
            "id", "username", "display_name", "avatar_url", "bio", "created_at",
            "followers_count", "following_count", "is_following", "follows_you",
        )

    def get_followers_count(self, obj):
        return obj.follower_set.count()

    def get_following_count(self, obj):
        return obj.following_set.count()

    def _viewer(self):
        request = self.context.get("request")
        return request.user if request and request.user.is_authenticated else None

    def get_is_following(self, obj):
        viewer = self._viewer()
        return bool(viewer) and Follow.objects.filter(follower=viewer, following=obj).exists()

    def get_follows_you(self, obj):
        viewer = self._viewer()
        return bool(viewer) and Follow.objects.filter(follower=obj, following=viewer).exists()


class MeSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ("id", "email", "username", "display_name", "avatar_url", "bio", "created_at")
        read_only_fields = ("id", "created_at")

    def validate_email(self, value):
        value = value.strip().lower()
        if User.objects.filter(email__iexact=value).exclude(pk=getattr(self.instance, "pk", None)).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return value

    def validate_username(self, value):
        value = value.strip()
        if User.objects.filter(username__iexact=value).exclude(pk=getattr(self.instance, "pk", None)).exists():
            raise serializers.ValidationError("This username is taken.")
        return value


class SignupSerializer(MeSerializer):
    password = serializers.CharField(write_only=True, style={"input_type": "password"})

    class Meta(MeSerializer.Meta):
        fields = MeSerializer.Meta.fields + ("password",)

    def validate_password(self, value):
        data = self.initial_data
        candidate = User(email=data.get("email", ""), username=data.get("username", ""), display_name=data.get("display_name", ""))
        try:
            password_validation.validate_password(value, user=candidate)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(list(exc.messages))
        return value

    def create(self, validated_data):
        password = validated_data.pop("password")
        return User.objects.create_user(password=password, **validated_data)


class LoginSerializer(serializers.Serializer):
    login = serializers.CharField(required=False, help_text="Email or username")
    email = serializers.CharField(required=False)
    username = serializers.CharField(required=False)
    password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        login = (attrs.get("login") or attrs.get("email") or attrs.get("username") or "").strip()
        if not login:
            raise serializers.ValidationError({"login": "Send your email or username."})
        field = "email__iexact" if "@" in login else "username__iexact"
        user = User.objects.filter(**{field: login}).first()
        if user is None or not user.check_password(attrs["password"]) or not user.is_active:
            raise serializers.ValidationError({"detail": "Wrong email/username or password."})
        attrs["user"] = user
        return attrs


class ChangePasswordSerializer(serializers.Serializer):
    old_password = serializers.CharField(write_only=True)
    new_password = serializers.CharField(write_only=True)

    def validate_old_password(self, value):
        if not self.context["request"].user.check_password(value):
            raise serializers.ValidationError("Current password is wrong.")
        return value

    def validate_new_password(self, value):
        password_validation.validate_password(value, user=self.context["request"].user)
        return value
